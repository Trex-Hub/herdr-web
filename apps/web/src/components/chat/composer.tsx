"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { ArrowUp, ClipboardPaste, Square, Terminal, X } from "lucide-react"
import type { Capabilities, Live } from "@herdr-web/agents/rows"
import { MAX_MESSAGE_CHARS } from "@herdr-web/protocol"
import { PasteSheet } from "@/components/chat/paste-sheet"
import { Button } from "@/components/ui/button"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { InputGroup, InputGroupAddon, InputGroupTextarea } from "@/components/ui/input-group"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { sentence, type ChatActions } from "@/lib/chat/actions"
import { blankDraft, change, grouped, insertPaste, inlinePaste, isLongPaste, normalizeNewlines, outgoing, pasteLabel, pastesInOrder, removePaste, savePaste, type Draft, type Edit } from "@/lib/chat/draft"
import { capitalise, formatTokens, parseSlash } from "@/lib/chat/format"
import { returnSends, useReturnKey, useTouchDevice } from "@/lib/return-key"

/** Drafts live in memory only, per agent, so moving between panes does not lose what was typed or pasted. */
const drafts = new Map<string, Draft>()
export const clearDrafts = () => drafts.clear()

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

export interface ComposerProps {
  actions: ChatActions
  capabilities: Capabilities
  live: Live
  /** Why nothing can be sent now (disconnected, pi gone); null when it can. */
  disabledReason: string | null
  /** The agent this composer is for: its draft is kept under it. */
  draftKey: string
  /** Switch the pane to the terminal view. */
  onShowTerminal: () => void
}

export function Composer({ actions, capabilities, live, disabledReason, draftKey, onShowTerminal }: ComposerProps) {
  const [draft, setDraft] = useState<Draft>(() => drafts.get(draftKey) ?? blankDraft())
  const text = draft.text
  const [editing, setEditing] = useState<number | null>(null) // the paste open in the sheet
  const [tooLong, setTooLong] = useState<number | null>(null) // the length of the message that was too long to send
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectorError, setSelectorError] = useState<string | null>(null)
  const [typed, setTyped] = useState<string | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const sendingRef = useRef(false)
  const caret = useRef<number | null>(null)
  const [returnKey] = useReturnKey()
  // Whether a plain Return sends; if not, it adds a line and the Send button sends.
  const returnSendsNow = returnSends(returnKey, useTouchDevice())

  // the backend's own words come first (pi-live missing or control off), then the generic one
  const reason = disabledReason ?? capabilities.disabled ?? (capabilities.send ? null : "This agent cannot take messages.")
  const disabled = reason !== null

  useEffect(() => {
    drafts.set(draftKey, draft)
  }, [draftKey, draft])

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

  const apply = (edit: Edit) => {
    caret.current = edit.caret
    setDraft(edit.draft)
    setTooLong(null)
  }

  const submit = async () => {
    const message = outgoing(draft) // every paste in full, where its token is; only typed text is trimmed
    if (message.trim() === "" || disabled || sendingRef.current) return
    if (message.length > MAX_MESSAGE_CHARS) {
      setError(null)
      setTooLong(message.length)
      return
    }
    sendingRef.current = true
    setTooLong(null)
    setSending(true)
    setError(null)
    const slash = parseSlash(message)
    // The backend's answer to a command comes when core has typed it and pi has taken it up, a few seconds on: the note is there from the start.
    setTyped(slash ? message : null)
    try {
      await actions.send(message)
      setDraft(blankDraft())
      if (slash?.opensPicker) onShowTerminal()
    } catch (e) {
      setTyped(null)
      setError(sentence(e)) // the text stays
    } finally {
      sendingRef.current = false
      setSending(false)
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
  const chips = pastesInOrder(draft)
  const sheetPaste = editing === null ? null : (chips.find((p) => p.n === editing) ?? null)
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
      <InputGroup className="rounded-2xl has-[[data-slot=input-group-control]:focus-visible]:ring-0">
        {chips.length > 0 && (
          <InputGroupAddon align="block-start" data-testid="paste-chips" className="max-h-28 flex-wrap justify-start gap-1.5 overflow-y-auto">
            {chips.map((paste) => (
              <span key={paste.n} data-testid="paste-chip" data-n={paste.n} className="inline-flex h-9 max-w-full items-center rounded-lg border border-border bg-muted/60 text-xs font-normal text-foreground">
                <button type="button" data-testid="paste-chip-open" disabled={disabled} className="flex h-full min-w-0 items-center gap-1.5 rounded-l-lg pr-1 pl-2.5 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none" onClick={() => setEditing(paste.n)}>
                  <ClipboardPaste className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{pasteLabel(paste)}</span>
                </button>
                <button type="button" data-testid="paste-chip-remove" aria-label={`Remove ${pasteLabel(paste)}`} disabled={disabled} className="flex h-full w-9 shrink-0 items-center justify-center rounded-r-lg text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none" onClick={() => apply(removePaste(draft, paste.n))}>
                  <X className="size-3.5" />
                </button>
              </span>
            ))}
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
          placeholder={reason ?? (live.working ? "Steer the agent…" : "Message the agent…")}
          className="min-h-10 resize-none text-[15px] leading-[1.6]"
          onChange={(e) => {
            const inputType = (e.nativeEvent as InputEvent).inputType
            apply(change(draft, e.target.value, e.target.selectionStart, inputType))
            if (typed) setTyped(null)
          }}
          onPaste={(e) => {
            const pasted = normalizeNewlines(e.clipboardData.getData("text/plain"))
            if (!isLongPaste(pasted)) return // a short paste is typed text, as the browser does it
            e.preventDefault()
            apply(insertPaste(draft, e.currentTarget.selectionStart, e.currentTarget.selectionEnd, pasted))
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
            <Button size="icon-sm" aria-label="Send" data-testid="send" disabled={disabled || sending || text.trim() === ""} onClick={() => void submit()}>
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
            apply(savePaste(draft, sheetPaste.n, edited))
            setEditing(null)
          }}
          onInline={(edited) => {
            apply(inlinePaste(draft, sheetPaste.n, edited))
            setEditing(null)
          }}
          onClose={() => setEditing(null)}
        />
      )}
      {shownError && (
        <p role="alert" data-testid="composer-error" className="pt-1 text-xs text-destructive">
          {shownError}
        </p>
      )}
    </div>
  )
}
