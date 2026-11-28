// A pi agent as a thread: history from its session file, live state from the messages pi sends.
import path from "node:path"
import {
  APPROVAL_RECORDS,
  EMPTY_LIVE,
  PAGE_SIZE,
  type Approval,
  type ApprovalRecord,
  type Ask,
  type Capabilities,
  type Identity,
  type Live,
  type Row,
  type Todos,
  type ThreadChange,
  type ThreadSnapshot,
} from "../rows.js"
import { ActionError, LineTooLong, type AnswerResult, type Page, type SendBlock, type Thread } from "../thread.js"
import { PI_LIVE_MAX_SEND_BYTES, type PiLiveChatMessage, type PiLiveItem, type PiLiveModel, type PiLiveOp, type PiLiveState, type ThreadAction, type ThreadAnswer } from "../pi-live/wire.js"
import { approvalOf, approvalRecord, closedBy } from "./approvals.js"
import { askOf } from "./asks.js"
import { showImages, type ThreadImages } from "./images.js"
import { buildRows } from "./rows.js"
import { isRecord, SessionLog } from "./session-log.js"

/** Who the thread is about: the terminal it sits in and the session pi said it is running. */
export interface PiThreadSession {
  terminalId: string
  session: { id: string | null; file: string | null; name: string | null; cwd: string | null }
}

export interface PiThreadOptions {
  /** Put one action on the wire. Throws an ActionError for a sentence the app should show, any other error for a dead connection. */
  send(message: ThreadAction): void
  /**
   * A sentence when this pi cannot be chatted with (its pi-live is too old, control is off). The rows are still shown;
   * the thread offers no send, stop, model or effort, and every action is refused with the sentence, asking nobody.
   */
  disabled?: string | null
  /** Put one answer to an open prompt on the wire. Same throwing as `send`. Absent: no connection to answer on. */
  sendAnswer?(message: ThreadAnswer): void
  /**
   * Where the bridge keeps uploaded images. With it, the `[Image #n: <path>]` the bridge wrote into a message is shown as
   * `[Image #n]`, with the file's id and its expiry on the row (`imageIds`); without it, texts are shown as they are.
   */
  images?: ThreadImages
  /** This pi-live takes images in a `send` (`"images"` in `welcome.features`, since 0.3). Absent: paths only. */
  inlineImages?: boolean
  /** How long an action, or an answer, waits for pi's reply. */
  actionTimeoutMs?: number
  /** After an `entries` message, how long to wait for pi's write to reach the file. */
  entryWaitMs?: number
  log?: (line: string) => void
}

const RETRY_EVERY_MS = 30

export class PiThread implements Thread {
  readonly kind = "pi"
  readonly terminalId: string
  closed = false

  private readonly log: SessionLog
  readonly disabled: string | null
  private state: PiLiveState | null = null
  private models: PiLiveModel[] = []
  private reply: Live["reply"] = null
  private tools = new Map<string, { name: string; argument?: string }>()
  private notice: Live["notice"] = null
  private asks = new Map<string, Ask>()
  /** Open guardrails prompts, and the result this app sent to one when pi took it (its close comes after). */
  private approvals = new Map<string, Approval>()
  private answered = new Map<string, string>()
  /** Guardrails prompts that closed, newest last. */
  private approved: ApprovalRecord[] = []
  /** The dialog of pi's own that is open, from the last `state`; cleared by a goodbye. */
  private dialog: Live["waiting"] = null
  private leafId: string | null = null

  private rows: Row[] = []
  private rowJson: string[] = []
  private resultEntries: ReturnType<typeof buildRows>["resultEntry"] = new Map()
  private imageEntries: ReturnType<typeof buildRows>["imageEntry"] = new Map()
  private todos: Todos | null = null

  private seq = 1
  private published: { identity: string; capabilities: string; live: string; todos: string }
  private listeners = new Set<(change: ThreadChange) => void>()
  private closeListeners: (() => void)[] = []

  private waiting: { leafId: string; replyDone: boolean; until: number; timer: ReturnType<typeof setTimeout> } | null = null
  private nextAction = 1
  private actions = new Map<string, { resolve: () => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  private nextAnswer = 1
  private answers = new Map<string, { resolve: (r: AnswerResult) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>()

  constructor(
    private readonly hello: PiThreadSession,
    private readonly options: PiThreadOptions,
  ) {
    this.terminalId = hello.terminalId
    this.disabled = options.disabled ?? null
    this.log = new SessionLog(readableFile(hello.session.file))
    this.rebuildRows()
    this.published = { identity: json(this.identity()), capabilities: json(this.capabilities()), live: json(this.live()), todos: json(this.todos) }
  }

  // ---- reading ----------------------------------------------------------------------------

  snapshot(): ThreadSnapshot {
    return this.makeSnapshot(this.seq)
  }

  private makeSnapshot(seq: number): ThreadSnapshot {
    return {
      seq,
      identity: this.identity(),
      rows: this.rows.slice(-PAGE_SIZE),
      hasMore: this.rows.length > PAGE_SIZE,
      live: this.live(),
      capabilities: this.capabilities(),
      todos: this.todos,
    }
  }

  subscribe(listener: (change: ThreadChange) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async page(beforeRowId: string, limit: number = PAGE_SIZE): Promise<Page> {
    const index = this.rows.findIndex((r) => r.id === beforeRowId)
    if (index < 0) throw new ActionError("That part of the conversation is no longer there. Reload the thread.")
    const size = Math.max(1, Math.min(limit, 500))
    const start = Math.max(0, index - size)
    return { rows: this.rows.slice(start, index), hasMore: start > 0 }
  }

  async toolResult(rowId: string): Promise<string> {
    const entry = this.resultEntries.get(rowId)
    if (!entry) throw new ActionError("That tool call has no result to show.")
    const message = entry.message as Record<string, unknown>
    if (message.role === "bashExecution") return typeof message.output === "string" ? message.output : ""
    const content = message.content
    if (typeof content === "string") return content
    if (!Array.isArray(content)) return ""
    return content
      .map((b: unknown) => (b && typeof b === "object" && (b as { type?: string }).type === "text" ? String((b as { text?: unknown }).text ?? "") : ""))
      .filter((s) => s !== "")
      .join("\n")
  }

  inlineImage(rowId: string, index: number): string | null {
    const message = this.imageEntries.get(rowId)?.message as Record<string, unknown> | undefined
    const content = message?.content
    if (!Array.isArray(content)) return null
    const block: unknown = content.filter((b: unknown) => isRecord(b) && b.type === "image")[index]
    return isRecord(block) && typeof block.data === "string" ? block.data : null
  }

  // ---- what pi sends ------------------------------------------------------------------------

  /** Take one validated message from pi. */
  handle(message: PiLiveChatMessage): void {
    if (this.closed) return
    let rowsDirty = false
    let replyDone = false
    switch (message.type) {
      case "state": {
        const was = this.state
        this.state = message
        this.dialog = message.waitingForUser ? { kind: message.waitingForUser.kind, title: message.waitingForUser.title ?? null } : null
        if (message.leafId !== this.leafId) {
          this.leafId = message.leafId
          rowsDirty = true
        }
        if (was?.working !== message.working) {
          rowsDirty = true // an unanswered tool call is running or interrupted
          if (message.working) this.notice = null
          else {
            this.reply = null
            this.tools.clear()
          }
        }
        if (was?.name !== message.name) rowsDirty = true
        break
      }
      case "models":
        this.models = message.list
        break
      case "reply":
        this.reply = message.blocks.length > 0 ? { blocks: message.blocks } : null
        break
      case "tool":
        if (message.phase === "start") this.tools.set(message.callId, { name: message.name, ...(message.argument !== undefined ? { argument: message.argument } : {}) })
        else this.tools.delete(message.callId)
        break
      case "notice":
        this.notice = { level: message.level, text: message.text }
        break
      case "entries": {
        rowsDirty = true
        if (message.leafId !== null) this.leafId = message.leafId
        replyDone = message.replyDone
        if (message.leafId !== null) replyDone = this.expect(message.leafId, message.replyDone)
        break
      }
    }
    if (replyDone && !this.waiting) this.reply = null
    this.publish(rowsDirty)
  }

  /** A prompt opened (or is listed in the welcome). Only ask_user's and guardrails' are kept; any other is left out with one log line. */
  openItem(item: PiLiveItem): void {
    if (this.closed) return
    const asked = askOf(item)
    if ("ask" in asked) {
      this.asks.set(asked.ask.id, asked.ask)
      this.publish(false)
      return
    }
    const gated = approvalOf(item)
    if ("approval" in gated) {
      this.approvals.set(gated.approval.id, gated.approval)
      this.publish(false)
      return
    }
    this.options.log?.(`pi-live: left out ${item.owner === "guardrails" ? gated.left : asked.left}`)
  }

  /** A prompt closed, by whoever (`by`: pi-live's `outcome.by`). A guardrails prompt leaves a record. */
  closeItem(id: string, by?: string): void {
    if (this.closed) return
    const approval = this.approvals.get(id)
    if (approval) {
      this.approvals.delete(id)
      this.record(approvalRecord(approval, closedBy(by), this.answered.get(id) ?? null))
      this.answered.delete(id)
      this.publish(false)
      return
    }
    if (this.asks.delete(id)) this.publish(false)
  }

  /** The pi said goodbye: nothing it held is open any more (prompts, and a dialog of its own). */
  clearItems(): void {
    if (this.closed || (this.asks.size === 0 && this.approvals.size === 0 && this.dialog === null)) return
    this.asks.clear()
    for (const approval of this.approvals.values()) this.record(approvalRecord(approval, "shutdown", null))
    this.approvals.clear()
    this.answered.clear()
    this.dialog = null
    this.publish(false)
  }

  private record(record: ApprovalRecord): void {
    this.approved = [...this.approved.filter((r) => r.id !== record.id), record].slice(-APPROVAL_RECORDS)
  }

  /** Pi answered an `answer`. One for no answer waiting (late, or unknown) is ignored. */
  settleAnswer(reqId: string, result: AnswerResult): void {
    const pending = this.answers.get(reqId)
    if (!pending) return
    this.answers.delete(reqId)
    clearTimeout(pending.timer)
    pending.resolve(result)
  }

  /** Pi answered an action: `error` is its sentence, null when it did it. An answer to an action not waiting (late, or unknown) is ignored. */
  settle(id: string, error: string | null): void {
    const action = this.actions.get(id)
    if (!action) return
    this.actions.delete(id)
    clearTimeout(action.timer)
    if (error === null) action.resolve()
    else action.reject(new ActionError(error))
  }

  /** pi-live reports after pi wrote, but a slow disk or a pending first write may still be behind it. */
  private expect(leafId: string, replyDone: boolean): boolean {
    if (this.waiting) {
      clearTimeout(this.waiting.timer)
      replyDone = replyDone || this.waiting.replyDone
      this.waiting = null
    }
    this.log.refresh()
    if (this.log.entries.has(leafId)) return replyDone
    const until = Date.now() + (this.options.entryWaitMs ?? 1500)
    this.waiting = { leafId, replyDone, until, timer: setTimeout(() => this.retry(), RETRY_EVERY_MS) }
    return replyDone
  }

  private retry(): void {
    const waiting = this.waiting
    if (!waiting || this.closed) return
    this.log.refresh()
    if (this.log.entries.has(waiting.leafId) || Date.now() >= waiting.until) {
      this.waiting = null
      if (waiting.replyDone) this.reply = null
      this.publish(true)
      return
    }
    waiting.timer = setTimeout(() => this.retry(), RETRY_EVERY_MS)
  }

  // ---- publishing ---------------------------------------------------------------------------

  private publish(rowsDirty: boolean): void {
    const change: Extract<ThreadChange, { type: "update" }> = { type: "update", seq: this.seq + 1 }
    let reset = false

    if (rowsDirty) {
      const old = this.rows
      const oldJson = this.rowJson
      this.rebuildRows()
      const diff = diffRows(old, oldJson, this.rows, this.rowJson)
      if (diff === "reset") reset = true
      else if (diff.length > 0) change.rows = diff
    }
    const identity = json(this.identity())
    if (identity !== this.published.identity) {
      this.published.identity = identity
      change.identity = this.identity()
    }
    const capabilities = json(this.capabilities())
    if (capabilities !== this.published.capabilities) {
      this.published.capabilities = capabilities
      change.capabilities = this.capabilities()
    }
    const live = json(this.live())
    if (live !== this.published.live) {
      this.published.live = live
      change.live = this.live()
    }
    const todos = json(this.todos)
    if (todos !== this.published.todos) {
      this.published.todos = todos
      change.todos = this.todos
    }

    if (reset) {
      this.seq++
      this.emit({ type: "reset", seq: this.seq, snapshot: this.makeSnapshot(this.seq) })
    } else if (change.rows || change.live || change.capabilities || change.identity || change.todos !== undefined) {
      this.seq++
      this.emit(change)
    }
  }

  private emit(change: ThreadChange): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(change)
      } catch (error) {
        this.options.log?.(`agents: a thread listener threw: ${String(error)}`)
      }
    }
  }

  private rebuildRows(): void {
    this.log.refresh()
    const { path } = this.log.branch(this.leafId)
    const built = buildRows(path, this.log.broken, this.state?.working ?? false, this.log.unreadable, this.options.images)
    this.rows = built.rows
    this.rowJson = built.rows.map(json)
    this.resultEntries = built.resultEntry
    this.imageEntries = built.imageEntry
    this.todos = built.todos
  }

  private identity(): Identity {
    const title = this.state?.name ?? this.log.name ?? this.hello.session.name ?? this.firstUserText()
    return {
      agent: "pi",
      terminalId: this.terminalId,
      sessionId: this.log.header?.id ?? this.hello.session.id,
      sessionFile: this.hello.session.file,
      title,
      cwd: this.hello.session.cwd ?? this.log.header?.cwd ?? null,
    }
  }

  private firstUserText(): string | null {
    const first = this.rows.find((r) => r.kind === "user")
    if (!first || first.kind !== "user") return null
    const line = first.text.trim().split("\n")[0] ?? ""
    return line === "" ? null : line.length > 80 ? `${line.slice(0, 79)}…` : line
  }

  private live(): Live {
    return {
      ...EMPTY_LIVE,
      working: this.state?.working ?? false,
      reply: this.reply,
      tools: [...this.tools].map(([callId, { name, argument }]) => ({ callId, name, ...(argument !== undefined ? { argument } : {}) })),
      pending: (this.state?.pending ?? []).map((m) => {
        const shown = showImages(m.text, this.options.images)
        return shown.imageIds.length > 0 ? { ...m, text: shown.text, imageIds: shown.imageIds } : m
      }),
      usage: this.state?.usage ?? null,
      notice: this.notice,
      asks: [...this.asks.values()].sort((a, b) => a.openedAt - b.openedAt),
      waiting: this.dialog,
      approvals: [...this.approvals.values()].sort((a, b) => a.openedAt - b.openedAt),
      approved: this.approved,
    }
  }

  private capabilities(): Capabilities {
    const model = this.state?.model
    if (this.disabled !== null) return { send: false, stop: false, models: null, efforts: null, disabled: this.disabled }
    return {
      send: true,
      stop: true,
      models:
        this.models.length > 0
          ? {
              list: this.models.map((m) => ({ id: `${m.provider}/${m.id}`, name: m.name, reasoning: m.reasoning, images: m.input === undefined ? null : m.input.includes("image") })),
              current: model ? `${model.provider}/${model.id}` : null,
            }
          : null,
      efforts: this.state && this.state.efforts.length > 0 ? { list: this.state.efforts, current: this.state.effort } : null,
    }
  }

  // ---- actions ------------------------------------------------------------------------------

  send(text: string, blocks?: SendBlock[]): Promise<void> {
    if (this.disabled !== null) return Promise.reject(new ActionError(this.disabled))
    if (text.trim() === "") return Promise.reject(new ActionError("There is nothing to send."))
    if (blocks === undefined || !this.canSendImages()) return this.request({ op: "send", text })
    return this.request({ op: "send", content: blocks }).catch((error: unknown) => {
      // Only a line that is too long has another way; any other refusal is the answer.
      if (!(error instanceof LineTooLong)) throw error
      const count = blocks.filter((b) => b.type === "image").length
      this.options.log?.(`pi-live: a message with ${count} image${count === 1 ? "" : "s"} is over the ${PI_LIVE_MAX_SEND_BYTES.toLocaleString("en-US")} bytes pi-live takes in a line; sent with file paths`)
      return this.request({ op: "send", text })
    })
  }

  canSendImages(): boolean {
    return this.options.inlineImages === true && this.disabled === null && (this.state?.model?.input?.includes("image") ?? false)
  }

  stop(): Promise<void> {
    return this.request({ op: "stop" })
  }

  setModel(id: string): Promise<void> {
    if (this.disabled !== null) return Promise.reject(new ActionError(this.disabled))
    if (this.models.length > 0 && !this.models.some((m) => `${m.provider}/${m.id}` === id)) {
      return Promise.reject(new ActionError(`pi does not offer the model “${id}”.`))
    }
    return this.request({ op: "set_model", model: id })
  }

  setEffort(level: string): Promise<void> {
    if (this.disabled !== null) return Promise.reject(new ActionError(this.disabled))
    const list = this.state?.efforts ?? []
    if (list.length > 0 && !list.includes(level)) {
      return Promise.reject(new ActionError(`This model does not take the effort “${level}”. It takes: ${list.join(", ")}.`))
    }
    return this.request({ op: "set_effort", effort: level })
  }

  clearInput(): Promise<void> {
    return this.request({ op: "clear_input" })
  }

  setName(name: string): Promise<void> {
    return this.request({ op: "set_name", name })
  }

  compact(instructions?: string): Promise<void> {
    return this.request({ op: "compact", ...(instructions !== undefined && instructions.trim() !== "" ? { instructions } : {}) })
  }

  answer(id: string, answer: unknown): Promise<AnswerResult> {
    const send = this.options.sendAnswer
    if (this.closed || !send) return Promise.reject(new ActionError("The agent is no longer connected."))
    const reqId = `q${this.nextAnswer++}`
    return new Promise<AnswerResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.answers.delete(reqId)
        reject(new ActionError("pi did not answer in time. It may be busy or gone."))
      }, this.options.actionTimeoutMs ?? 10_000)
      // A guardrails prompt pi takes an answer for closes next: remember what was sent, for its record.
      const gated = this.approvals.has(id) && typeof answer === "object" && answer !== null && typeof (answer as { result?: unknown }).result === "string"
      const settle = gated
        ? (r: AnswerResult) => {
            if (r.status === "delivered" && this.approvals.has(id)) this.answered.set(id, (answer as { result: string }).result)
            resolve(r)
          }
        : resolve
      this.answers.set(reqId, { resolve: settle, reject, timer })
      try {
        send({ reqId, id, answer })
      } catch (error) {
        this.answers.delete(reqId)
        clearTimeout(timer)
        reject(error instanceof ActionError ? error : new ActionError("The agent is no longer connected."))
      }
    })
  }

  private request(op: PiLiveOp): Promise<void> {
    if (this.disabled !== null) return Promise.reject(new ActionError(this.disabled))
    if (this.closed) return Promise.reject(new ActionError("The agent is no longer connected."))
    const id = `a${this.nextAction++}`
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.actions.delete(id)
        reject(new ActionError("pi did not answer in time. It may be busy or gone."))
      }, this.options.actionTimeoutMs ?? 10_000)
      this.actions.set(id, { resolve, reject, timer })
      try {
        this.options.send({ type: "action", id, ...op })
      } catch (error) {
        this.actions.delete(id)
        clearTimeout(timer)
        reject(error instanceof ActionError ? error : new ActionError("The agent is no longer connected."))
      }
    })
  }

  // ---- ending -------------------------------------------------------------------------------

  onClose(listener: () => void): void {
    if (this.closed) listener()
    else this.closeListeners.push(listener)
  }

  /** The connection ended, or the backend is done with it. */
  close(): void {
    if (this.closed) return
    this.closed = true
    if (this.waiting) clearTimeout(this.waiting.timer)
    this.waiting = null
    for (const [, action] of this.actions) {
      clearTimeout(action.timer)
      action.reject(new ActionError("The agent is no longer connected."))
    }
    this.actions.clear()
    for (const [, pending] of this.answers) {
      clearTimeout(pending.timer)
      pending.reject(new ActionError("The agent is no longer connected."))
    }
    this.answers.clear()
    this.asks.clear()
    this.approvals.clear()
    this.answered.clear()
    this.dialog = null
    this.listeners.clear()
    for (const listener of this.closeListeners.splice(0)) listener()
  }
}

/** Only an absolute path to a `.jsonl` file is read: a hello names the file, and what it names is not trusted. */
function readableFile(file: string | null): string | null {
  return file !== null && path.isAbsolute(file) && file.endsWith(".jsonl") ? file : null
}

function json(value: unknown): string {
  return JSON.stringify(value)
}

/** "reset" when the old rows are not a prefix of the new ones (the branch moved); else the upserts. */
function diffRows(old: Row[], oldJson: string[], next: Row[], nextJson: string[]): Row[] | "reset" {
  if (next.length < old.length) return "reset"
  const out: Row[] = []
  for (let i = 0; i < old.length; i++) {
    if (old[i]!.id !== next[i]!.id) return "reset"
    if (oldJson[i] !== nextJson[i]) out.push(next[i]!)
  }
  for (let i = old.length; i < next.length; i++) out.push(next[i]!)
  return out
}
