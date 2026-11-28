"use client"

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { ArrowUp, ClipboardPaste, Image as ImageIcon, Plus, Square, Terminal, X } from "lucide-react"
import type { Capabilities, Live } from "@herdr-web/agents/rows"
import { MAX_MESSAGE_CHARS } from "@herdr-web/protocol"
import { ImageViewer } from "@/components/chat/image-viewer"
import { PasteSheet } from "@/components/chat/paste-sheet"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { InputGroup, InputGroupAddon, InputGroupTextarea } from "@/components/ui/input-group"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { sentence, type ChatActions } from "@/lib/chat/actions"
import { blankDraft, change, chipsInOrder, dropImage, grouped, imagesInOrder, insertImage, insertPaste, inlinePaste, isLongPaste, MAX_IMAGES, normalizeNewlines, outgoing, outgoingImages, pasteLabel, pastesInOrder, patchImage, removeImage, removePaste, savePaste, uploading, type Attached, type Draft, type Edit } from "@/lib/chat/draft"
import { browserStorage, readDraft, Saver, sweepDrafts, unfinished, wipeDrafts, type Owner } from "@/lib/chat/draft-store"
import { capitalise, formatTokens, parseSlash } from "@/lib/chat/format"
import { imageUrl, learnIfGone, useGone } from "@/lib/chat/image-view"
import { ACCEPT, blindModelWarning, hasFiles, prepare, sortFiles, TOO_MANY } from "@/lib/chat/images"
import { returnSends, useReturnKey, useTouchDevice } from "@/lib/return-key"

/**
 * The store of drafts, per agent, so moving between panes does not lose what was typed, pasted or attached. They are kept in
 * localStorage too (draft-store.ts), so a reload does not either. A draft is read from here by the composer showing it, and
 * what a send's answer or an upload's end does to a draft it does by key, whether or not a composer is showing it.
 */
const drafts = new Map<string, Draft>()

/** What the composer of a key is for: the draft's key in memory is the terminal's address with the time it was created. */
const owners = new Map<string, Owner>()
const slotOf = (owner: Owner): string => {
  const key = `${owner.created}@${owner.address}`
  owners.set(key, owner)
  return key
}

/** What a terminal with no draft shows. One object, so that reading it again is not a change. */
const BLANK = blankDraft()

/** Keys whose stored draft has been looked for. */
const looked = new Set<string>()

/** Keys whose message is on its way: nothing in them can be changed until the backend has answered. */
const waiting = new Set<string>()

const listeners = new Map<string, Set<() => void>>()
function subscribe(key: string, listener: () => void): () => void {
  let set = listeners.get(key)
  if (!set) listeners.set(key, (set = new Set()))
  set.add(listener)
  return () => void set.delete(listener)
}
const notify = (key: string) => {
  for (const listener of [...(listeners.get(key) ?? [])]) listener()
}

/** The composer on screen for a draft, which an upload that ends while it is there reaches. */
interface View {
  fail(message: string): void
}
const views = new Map<string, View>()

/** What an upload failed with while its composer was not on screen, kept for the draft until that composer is back. Not stored. */
const notices = new Map<string, string>()

/** Counts up for the life of the page: one image's name, whatever number its marker has. */
let uids = 0

const saver = new Saver()

/**
 * The draft of a key: the one in memory, else the one stored for this terminal, else a blank one. Storage is read the
 * first time only. A stored image that did not finish uploading has lost its marker, and says so when the composer is shown.
 */
function draftFor(key: string): Draft {
  const known = drafts.get(key)
  if (known) return known
  const owner = owners.get(key)
  if (!owner || looked.has(key)) return BLANK
  looked.add(key)
  const found = readDraft(browserStorage(), owner, { uid: () => ++uids, url: imageUrl }, Date.now())
  saver.adopt(owner, found?.stored ?? null)
  if (!found) return BLANK
  drafts.set(key, found.draft)
  if (found.lost.length > 0) {
    notices.set(key, unfinished(found.lost))
    saver.schedule(key, owner, found.draft) // the copy in storage still has them
  }
  return found.draft
}

/** Keep the draft, let go of the object URL of each image it no longer has, and tell whoever shows it. */
function keep(key: string, next: Draft) {
  const before = drafts.get(key)
  drafts.set(key, next)
  for (const image of before?.images ?? []) if (!next.images.some((i) => i.uid === image.uid)) URL.revokeObjectURL(image.url)
  const owner = owners.get(key)
  if (owner) saver.schedule(key, owner, next)
  notify(key)
}

/** A change to a draft that does not come from the composer's own handlers: an upload's progress, its end. */
function update(key: string, f: (draft: Draft) => Draft) {
  const before = drafts.get(key)
  if (!before) return
  const next = f(before)
  if (next === before) return
  keep(key, next)
}

/** Say a sentence about a draft: in the error line of its composer if one is showing, else when one is back. */
function say(key: string, why: string) {
  const view = views.get(key)
  if (view) view.fail(why)
  else {
    const said = notices.get(key)
    if (!said?.includes(why)) notices.set(key, said ? `${said} ${why}` : why)
  }
}

/** The message of a draft goes: nothing in it can change until the answer, and no copy of it is kept in storage. */
function startSend(key: string) {
  waiting.add(key)
  const owner = owners.get(key)
  if (owner) saver.hold(key, owner)
  notify(key)
}

/** The answer was yes: the draft is gone, in memory and in storage, whoever is showing it. */
function sent(key: string) {
  waiting.delete(key)
  const owner = owners.get(key)
  if (owner) saver.clear(key, owner)
  keep(key, blankDraft())
}

/** The answer was no: the draft is as it was, open to changes again, and is written again. */
function notSent(key: string) {
  waiting.delete(key)
  const owner = owners.get(key)
  if (owner) saver.release(key, owner, draftFor(key))
  notify(key)
}

/** Prepare a file and put it up; the chip is the draft's `uid` image. When it fails the image and its marker go, and the composer says why: now, or when it is back. */
async function upload(key: string, actions: ChatActions, uid: number, file: File) {
  try {
    const blob = await prepare(file)
    const id = await actions.uploadImage(blob, (progress) => update(key, (d) => patchImage(d, uid, { progress })))
    update(key, (d) => patchImage(d, uid, { id, progress: 1 }))
  } catch (e) {
    // Not told of an image that is no longer in the draft: it was sent, or the draft cleared, while it went up.
    if (!drafts.get(key)?.images.some((i) => i.uid === uid)) return
    update(key, (d) => dropImage(d, uid))
    say(key, sentence(e))
  }
}

/** What a reload does to the page: everything in memory goes, and storage stays as it is. */
export const forgetDrafts = () => {
  drafts.clear()
  notices.clear()
  looked.clear()
  waiting.clear()
  saver.reset()
  swept = false
}

/** Nothing kept, in memory or in storage (tests start from nothing). */
export const clearDrafts = () => {
  for (const draft of drafts.values()) for (const image of draft.images) URL.revokeObjectURL(image.url)
  forgetDrafts()
  wipeDrafts(browserStorage())
}

/** Drafts not saved for 7 days go when the page has loaded: with the first composer that is shown. */
let swept = false
function sweepOnce() {
  if (swept) return
  swept = true
  sweepDrafts(browserStorage(), Date.now())
}

const MAX_LINES = 8

/** The small ring at the right of the composer; the numbers show on hover. */
export function UsageRing({ usage }: { usage: NonNullable<Live["usage"]> }) {
  const percent = usage.percent ?? (usage.tokens !== null ? (usage.tokens / usage.window) * 100 : null)
  if (percent === null) return null
  const clamped = Math.min(100, Math.max(0, percent))
  const r = 7
  const c = 2 * Math.PI * r
  const used = usage.tokens !== null ? `${formatTokens(usage.tokens)} of ${formatTokens(usage.window)} tokens` : `window ${formatTokens(usage.window)} tokens`
  const text = `Context ${Math.round(clamped)}% · ${used}`
  return (
    <HoverCard>
      <HoverCardTrigger
        render={
          <span data-testid="usage" data-percent={Math.round(clamped)} role="img" aria-label={text} className="flex items-center gap-1 px-1">
            <svg viewBox="0 0 20 20" className="size-4 -rotate-90">
              <circle cx="10" cy="10" r={r} fill="none" strokeWidth="3" className="stroke-muted-foreground/40" />
              <circle cx="10" cy="10" r={r} fill="none" strokeWidth="3" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - clamped / 100)} className={clamped >= 90 ? "stroke-destructive" : "stroke-foreground/60"} />
            </svg>
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{Math.round(clamped)}%</span>
          </span>
        }
      />
      <HoverCardContent side="top" className="w-auto text-xs" data-testid="usage-card">
        {text}
      </HoverCardContent>
    </HoverCard>
  )
}

interface ChooserProps {
  label: string
  testId: string
  items: { value: string; label: string }[]
  current: string | null
  onChoose: (value: string) => Promise<void>
  onError: (message: string | null) => void
  disabled: boolean
}

/** A selector whose change shows at once and is put back, with the error, when it fails. */
function Chooser({ label, testId, items, current, onChoose, onError, disabled }: ChooserProps) {
  const [chosen, setChosen] = useState<string | null>(null)
  // What the agent reports takes over again as soon as it differs from what was chosen
  useEffect(() => {
    if (chosen !== null && current === chosen) setChosen(null)
  }, [current, chosen])
  const shown = chosen ?? current
  return (
    <Select
      value={shown}
      items={items}
      disabled={disabled}
      onValueChange={(value) => {
        if (typeof value !== "string" || value === shown) return
        const before = chosen
        setChosen(value)
        onError(null)
        onChoose(value).catch((e) => {
          setChosen(before)
          onError(sentence(e))
        })
      }}
    >
      <SelectTrigger size="sm" aria-label={label} data-testid={testId} className="h-7 max-w-52 border-0 bg-transparent px-2 text-xs text-foreground/70 shadow-none hover:bg-muted hover:text-foreground disabled:text-muted-foreground">
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent align="start" alignItemWithTrigger={false} className="min-w-48">
        {items.map((i) => (
          <SelectItem key={i.value} value={i.value} data-testid={`${testId}-option`}>
            {i.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** An image in the chip row: its thumbnail, its marker's number and name, a bar while it goes up, and Remove. */
function ImageChip({ image, disabled, onOpen, onRemove }: { image: Attached; disabled: boolean; onOpen: () => void; onRemove: () => void }) {
  const up = image.id === null
  // Gone from the backend: one that came back from a reload and was answered 404.
  const expired = useGone(image.id)
  const [broken, setBroken] = useState(false)
  const label = `Image #${image.n}`
  return (
    <span data-testid="image-chip" data-n={image.n} data-state={up ? "uploading" : expired ? "expired" : "ready"} className="relative inline-flex h-9 max-w-full items-center overflow-hidden rounded-lg border border-border bg-muted/60 text-xs font-normal text-foreground">
      <button type="button" data-testid="image-chip-open" className="flex h-full min-w-0 items-center gap-1.5 rounded-l-lg pr-1 pl-1.5 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50" onClick={onOpen}>
        {expired || broken ? (
          <ImageIcon data-testid="image-chip-icon" className="size-6 shrink-0 rounded-md p-1 text-muted-foreground" />
        ) : (
          <img
            src={image.url}
            alt=""
            data-testid="image-chip-thumb"
            className={cn("size-6 shrink-0 rounded-md object-cover", up && "opacity-60")}
            // A picture from the backend that does not load: gone, or just not reachable, which the backend's answer says.
            onError={() => {
              setBroken(true)
              if (image.id !== null) void learnIfGone(image.id)
            }}
          />
        )}
        <span className={cn("truncate", expired && "text-muted-foreground")}>
          {label} <span className="text-muted-foreground">· {expired ? "expired" : image.name}</span>
        </span>
      </button>
      <button type="button" data-testid="image-chip-remove" aria-label={`Remove ${label}`} disabled={disabled} className="flex h-full w-9 shrink-0 items-center justify-center rounded-r-lg text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none" onClick={onRemove}>
        <X className="size-3.5" />
      </button>
      {up && (
        <span role="progressbar" aria-label={`${label} uploading`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(image.progress * 100)} data-testid="image-chip-progress" className="absolute inset-x-0 bottom-0 h-0.5 bg-border">
          <span className="block h-full bg-foreground/70 transition-[width]" style={{ width: `${Math.round(image.progress * 100)}%` }} />
        </span>
      )}
    </span>
  )
}

export interface ComposerProps {
  actions: ChatActions
  capabilities: Capabilities
  live: Live
  /** Why nothing can be sent now (disconnected, pi gone); null when it can. */
  disabledReason: string | null
  /** The agent this composer is for: its draft is kept under it. */
  draftKey: string
  /** When that terminal was created (`created_ms`): a draft stored for the same address and another time is another agent's, and is not used. */
  created: number
  /** Switch the pane to the terminal view. */
  onShowTerminal: () => void
}

export function Composer({ actions, capabilities, live, disabledReason, draftKey, created, onShowTerminal }: ComposerProps) {
  const key = slotOf({ address: draftKey, created })
  const follow = useMemo(() => (listener: () => void) => subscribe(key, listener), [key])
  // The server renders a blank box: a page that is hydrated reads the stored draft once it has, and one that is not (the real app) reads it at once.
  const draft = useSyncExternalStore(follow, () => draftFor(key), () => BLANK)
  const sending = useSyncExternalStore(follow, () => waiting.has(key), () => false)
  const text = draft.text
  const [dropping, setDropping] = useState(false) // a drag with files is over the composer
  const [editing, setEditing] = useState<number | null>(null) // the paste open in the sheet
  const [viewing, setViewing] = useState<number | null>(null) // the image open in the viewer
  const [tooLong, setTooLong] = useState<number | null>(null) // the length of the message that was too long to send
  const [error, setError] = useState<string | null>(null)
  const [selectorError, setSelectorError] = useState<string | null>(null)
  const [typed, setTyped] = useState<string | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const caret = useRef<number | null>(null)
  const dragDepth = useRef(0) // dragenter and dragleave come in pairs for every child the drag passes over
  const focused = useRef(false) // the box has had a caret since it was shown; before that its selection means nothing
  const [returnKey] = useReturnKey()
  // Whether a plain Return sends; if not, it adds a line and the Send button sends.
  const returnSendsNow = returnSends(returnKey, useTouchDevice())

  // the backend's own words come first (pi-live missing or control off), then the generic one
  const reason = disabledReason ?? capabilities.disabled ?? (capabilities.send ? null : "This agent cannot take messages.")
  const disabled = reason !== null
  // While a send waits for its answer the box takes nothing: not typing, a paste, a drop, the picker, nor a chip's remove.
  const frozen = disabled || sending

  // Things that end while this is on screen come in through here: an upload, a send. One that ended while it was not has left its sentence.
  useEffect(() => {
    sweepOnce()
    const view: View = { fail: setError }
    views.set(key, view)
    const said = notices.get(key)
    if (said !== undefined) {
      notices.delete(key)
      setError(said)
    }
    return () => {
      if (views.get(key) === view) views.delete(key)
    }
  }, [key])

  // Grows with the text, up to about eight lines. A caret an edit asked for is set once the new text is in.
  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = "auto"
    const line = parseFloat(getComputedStyle(el).lineHeight) || 20
    const limit = line * MAX_LINES
    el.style.height = `${Math.min(el.scrollHeight, limit)}px`
    el.style.overflowY = el.scrollHeight > limit ? "auto" : "hidden"
    const at = caret.current
    caret.current = null
    // Only while the box has focus: setting a caret must not bring the phone keyboard up for a tap on a chip.
    if (at !== null && document.activeElement === el) el.setSelectionRange(at, at)
  }, [text])

  // What the handlers edit: the draft as it is now, which an upload that has just moved on may have changed before this render.
  const latest = (): Draft => draftFor(key)

  const commit = (next: Draft) => keep(key, next)

  const apply = (edit: Edit) => {
    if (waiting.has(key)) return // a send is waiting for its answer
    caret.current = edit.caret
    commit(edit.draft)
    setTooLong(null)
  }

  /**
   * Files from a paste, a drop or the picker, all the same: the ones that pass the checks get a marker and a chip
   * and go up at once; the others are refused with their sentence, and do not hold up the rest.
   * A paste takes the place of what is selected; a drop or the picker adds at the caret.
   */
  const add = (files: File[], replace: boolean) => {
    if (files.length === 0 || disabled || waiting.has(key)) return
    const now = latest()
    const { accepted, refusals } = sortFiles(files, imagesInOrder(now).length, now.nextImage)
    setError(refusals)
    if (accepted.length === 0) return
    const el = area.current
    const where = el && focused.current ? { start: replace ? el.selectionStart : el.selectionEnd, end: el.selectionEnd } : { start: now.text.length, end: now.text.length }
    let edit: Edit = { draft: now, caret: where.start }
    let { start, end } = where
    const ups: { uid: number; file: File }[] = []
    for (const file of accepted) {
      const uid = ++uids
      edit = insertImage(edit.draft, start, end, { uid, name: file.name || "image", url: URL.createObjectURL(file) })
      start = end = edit.caret
      ups.push({ uid, file })
    }
    apply(edit)
    if (typed) setTyped(null)
    for (const { uid, file } of ups) void upload(key, actions, uid, file)
  }

  const submit = async () => {
    const now = latest()
    const message = outgoing(now) // every paste in full, where its token is; only typed text is trimmed
    if (message.trim() === "" || disabled || waiting.has(key) || uploading(now)) return
    // A marker that came back (typed again, or put back by an undo) can make it more than the box lets you add.
    if (imagesInOrder(now).length > MAX_IMAGES) {
      setError(TOO_MANY)
      return
    }
    if (message.length > MAX_MESSAGE_CHARS) {
      setError(null)
      setTooLong(message.length)
      return
    }
    startSend(key)
    setTooLong(null)
    setError(null)
    const slash = parseSlash(message)
    // The backend's answer to a command comes when core has typed it and pi has taken it up, a few seconds on: the note is there from the start.
    setTyped(slash ? message : null)
    try {
      const images = outgoingImages(now)
      await (images.length > 0 ? actions.send(message, images) : actions.send(message))
      sent(key) // through the store, by its key: this composer may not be on screen any more
      if (slash?.opensPicker) onShowTerminal()
    } catch (e) {
      setTyped(null)
      notSent(key)
      say(key, sentence(e)) // the text stays
    }
  }

  const [stopping, setStopping] = useState(false)
  const stop = async () => {
    setStopping(true)
    setError(null)
    try {
      await actions.stop()
    } catch (e) {
      setError(sentence(e))
    } finally {
      setStopping(false)
    }
  }

  const models = capabilities.models
  const efforts = capabilities.efforts && capabilities.efforts.list.length > 1 ? capabilities.efforts : null
  const shownError = error ?? selectorError ?? (tooLong !== null ? `This message is ${grouped(tooLong)} characters. The most is ${grouped(MAX_MESSAGE_CHARS)}.` : null)
  const chips = chipsInOrder(draft)
  const sheetPaste = editing === null ? null : (pastesInOrder(draft).find((p) => p.n === editing) ?? null)
  const viewed = viewing === null ? null : (imagesInOrder(draft).find((i) => i.n === viewing) ?? null)
  const busy = uploading(draft)
  const blindWarning = blindModelWarning(models, imagesInOrder(draft).length)
  const viewedGone = useGone(viewed?.id ?? null)
  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-3" data-testid="composer" data-disabled={disabled}>
      {reason && (
        <div role="status" data-testid="composer-disabled" className="sr-only">
          {reason}
        </div>
      )}
      {typed && (
        <div data-testid="typed-note" className="flex items-center gap-2 pb-1 text-xs text-muted-foreground">
          <span>Typed into the terminal. pi runs it a few seconds after it is typed.</span>
          <Button variant="link" size="xs" data-testid="show-terminal" onClick={onShowTerminal}>
            <Terminal /> Show terminal
          </Button>
        </div>
      )}
      {blindWarning && (
        <p role="status" data-testid="composer-model-warning" className="pb-1 text-xs text-muted-foreground">
          {blindWarning}
        </p>
      )}
      <InputGroup
        data-dropping={dropping}
        className="rounded-2xl has-[[data-slot=input-group-control]:focus-visible]:ring-0 data-[dropping=true]:border-ring data-[dropping=true]:ring-3 data-[dropping=true]:ring-ring/50"
        onDragEnter={(e) => {
          if (!hasFiles(e.dataTransfer)) return
          e.preventDefault()
          dragDepth.current++
          if (!frozen) setDropping(true)
        }}
        onDragOver={(e) => {
          if (!hasFiles(e.dataTransfer)) return
          e.preventDefault() // what makes it a place to drop
          e.dataTransfer.dropEffect = frozen ? "none" : "copy"
        }}
        onDragLeave={(e) => {
          if (!hasFiles(e.dataTransfer)) return
          dragDepth.current = Math.max(0, dragDepth.current - 1)
          if (dragDepth.current === 0) setDropping(false)
        }}
        onDrop={(e) => {
          if (!hasFiles(e.dataTransfer)) return
          e.preventDefault() // a file dropped on a page is opened by the browser, in place of the chat
          dragDepth.current = 0
          setDropping(false)
          add(Array.from(e.dataTransfer.files), false)
        }}
      >
        {dropping && (
          <div data-testid="drop-overlay" className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl border-2 border-dashed border-ring bg-background/85 text-sm font-medium text-foreground">
            Drop images to attach
          </div>
        )}
        {chips.length > 0 && (
          <InputGroupAddon align="block-start" data-testid="paste-chips" className="max-h-28 flex-wrap justify-start gap-1.5 overflow-y-auto">
            {chips.map((chip) =>
              chip.kind === "paste" ? (
                <span key={`p${chip.paste.n}`} data-testid="paste-chip" data-n={chip.paste.n} className="inline-flex h-9 max-w-full items-center rounded-lg border border-border bg-muted/60 text-xs font-normal text-foreground">
                  <button type="button" data-testid="paste-chip-open" disabled={frozen} className="flex h-full min-w-0 items-center gap-1.5 rounded-l-lg pr-1 pl-2.5 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none" onClick={() => setEditing(chip.paste.n)}>
                    <ClipboardPaste className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{pasteLabel(chip.paste)}</span>
                  </button>
                  <button type="button" data-testid="paste-chip-remove" aria-label={`Remove ${pasteLabel(chip.paste)}`} disabled={frozen} className="flex h-full w-9 shrink-0 items-center justify-center rounded-r-lg text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none" onClick={() => apply(removePaste(latest(), chip.paste.n))}>
                    <X className="size-3.5" />
                  </button>
                </span>
              ) : (
                <ImageChip key={`i${chip.image.n}`} image={chip.image} disabled={frozen} onOpen={() => setViewing(chip.image.n)} onRemove={() => apply(removeImage(latest(), chip.image.n))} />
              ),
            )}
          </InputGroupAddon>
        )}
        <InputGroupTextarea
          ref={area}
          data-testid="composer-input"
          aria-label="Message"
          rows={1}
          enterKeyHint={returnSendsNow ? "send" : "enter"}
          value={text}
          disabled={disabled}
          readOnly={sending}
          onFocus={() => (focused.current = true)}
          placeholder={reason ?? (live.working ? "Steer the agent…" : "Message the agent…")}
          className="min-h-10 resize-none text-[15px] leading-[1.6]"
          onChange={(e) => {
            const inputType = (e.nativeEvent as InputEvent).inputType
            apply(change(latest(), e.target.value, e.target.selectionStart, inputType))
            if (typed) setTyped(null)
          }}
          onPaste={(e) => {
            const plain = e.clipboardData.getData("text/plain")
            // Text that came with the image wins, and goes in as text; an image alone is attached.
            const files = plain === "" ? Array.from(e.clipboardData.files ?? []) : []
            if (files.length > 0) {
              e.preventDefault()
              add(files, true)
              return
            }
            const pasted = normalizeNewlines(plain)
            if (!isLongPaste(pasted)) return // a short paste is typed text, as the browser does it
            e.preventDefault()
            apply(insertPaste(latest(), e.currentTarget.selectionStart, e.currentTarget.selectionEnd, pasted))
            if (typed) setTyped(null)
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return
            // An input method still composing (Enter picks a candidate) is never a send, whatever the key.
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            // Cmd+Enter and Ctrl+Enter send in every mode (an iPad with a hardware keyboard).
            if (!e.metaKey && !e.ctrlKey && (e.shiftKey || !returnSendsNow)) return // a new line
            e.preventDefault()
            void submit()
          }}
        />
        <InputGroupAddon align="block-end" className="gap-1">
          <Button variant="ghost" size="icon-sm" aria-label="Attach images" data-testid="attach" disabled={frozen} onClick={() => picker.current?.click()}>
            <Plus />
          </Button>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            tabIndex={-1}
            accept={ACCEPT}
            data-testid="attach-input"
            onChange={(e) => {
              add(Array.from(e.target.files ?? []), false)
              e.target.value = "" // the same file can be picked again
            }}
          />
          {models && models.list.length > 0 && (
            <Chooser label="Model" testId="model-select" items={models.list.map((m) => ({ value: m.id, label: m.name }))} current={models.current} onChoose={actions.setModel} onError={setSelectorError} disabled={disabled} />
          )}
          {efforts && <Chooser label="Effort" testId="effort-select" items={efforts.list.map((l) => ({ value: l, label: capitalise(l) }))} current={efforts.current} onChoose={actions.setEffort} onError={setSelectorError} disabled={disabled} />}
          <span className="flex-1" />
          {live.usage && <UsageRing usage={live.usage} />}
          {/* While working with nothing typed and Stop is available, Stop alone; otherwise Send is there (steering in-place while working, disabled while working with nothing to steer and no Stop). Idle, Send alone. */}
          {live.working && capabilities.stop && (
            <Button variant="outline" size="icon-sm" aria-label="Stop" data-testid="stop" disabled={stopping || disabledReason !== null} onClick={() => void stop()}>
              <Square className="fill-current" />
            </Button>
          )}
          {!(live.working && text.trim() === "" && capabilities.stop) && (
            <Button size="icon-sm" aria-label="Send" data-testid="send" disabled={disabled || sending || busy || text.trim() === ""} onClick={() => void submit()}>
              <ArrowUp />
            </Button>
          )}
        </InputGroupAddon>
      </InputGroup>
      {sheetPaste && (
        <PasteSheet
          key={sheetPaste.n}
          paste={sheetPaste}
          onSave={(edited) => {
            apply(savePaste(latest(), sheetPaste.n, edited))
            setEditing(null)
          }}
          onInline={(edited) => {
            apply(inlinePaste(latest(), sheetPaste.n, edited))
            setEditing(null)
          }}
          onClose={() => setEditing(null)}
        />
      )}
      {viewed && <ImageViewer key={viewed.uid} label={`Image #${viewed.n}`} src={viewed.url} id={viewed.id ?? undefined} expired={viewedGone} note={viewed.name} onClose={() => setViewing(null)} />}
      {shownError && (
        <p role="alert" data-testid="composer-error" className="pt-1 text-xs text-destructive">
          {shownError}
        </p>
      )}
    </div>
  )
}
