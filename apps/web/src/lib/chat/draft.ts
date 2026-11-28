/**
 * The composer's draft, without React: the text in the box, and the long pastes held out of it.
 *
 * A long paste leaves a token in the text, `[Pasted text #1 · 42 lines]`, and keeps its full text
 * here. A token counts only while its exact characters are in the text: every edit reconciles the
 * pastes against the text, so a token that was edited, cut or deleted takes its paste with it and
 * the characters left over are plain typed text. Every function returns a new draft and where the
 * caret goes. Attachments (DEV-45) add their own kind of token to the same text.
 */

export interface Paste {
  /** Counts up within a draft and is not reused. */
  n: number
  text: string
}

export interface Draft {
  text: string
  pastes: Paste[]
  /** The number the next paste gets. */
  next: number
}

/** The result of an edit: the new draft, and where the caret goes in its text. */
export interface Edit {
  draft: Draft
  caret: number
}

/** A paste is long when it is over this many lines or over this many characters. */
export const MAX_PASTE_LINES = 10
export const MAX_PASTE_CHARS = 2000

export const blankDraft = (): Draft => ({ text: "", pastes: [], next: 1 })

/** Textareas hold `\n` only; so do pastes. */
export const normalizeNewlines = (text: string): string => text.replace(/\r\n?/g, "\n")

/** A trailing newline ends the last line; it does not start another. */
export function lineCount(text: string): number {
  let lines = 1
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) lines++
  return text.endsWith("\n") ? lines - 1 : lines
}

/** Takes in text already run through `normalizeNewlines`. */
export const isLongPaste = (text: string): boolean => lineCount(text) > MAX_PASTE_LINES || text.length > MAX_PASTE_CHARS

/** Always en-US grouping, whatever the browser's locale: the label is part of what is typed. */
export const grouped = (n: number): string => n.toLocaleString("en-US")

/** "42 lines" for a paste over 10 lines, else "3,412 chars". */
export function pasteSize(text: string): string {
  const lines = lineCount(text)
  if (lines > MAX_PASTE_LINES) return `${grouped(lines)} lines`
  return text.length === 1 ? "1 char" : `${grouped(text.length)} chars`
}

/** The chip's label: `Pasted text #1 · 42 lines`. */
export const pasteLabel = (paste: Paste): string => `Pasted text #${paste.n} \u00b7 ${pasteSize(paste.text)}`

/** What stands for the paste in the text. */
export const pasteToken = (paste: Paste): string => `[${pasteLabel(paste)}]`

export interface Span {
  n: number
  start: number
  end: number
}

/** Where each paste's token is in the text, in text order. Its first occurrence is the token; a second copy is typed text. */
export function tokenSpans(draft: Draft): Span[] {
  const spans: Span[] = []
  for (const paste of draft.pastes) {
    const token = pasteToken(paste)
    const start = draft.text.indexOf(token)
    if (start >= 0) spans.push({ n: paste.n, start, end: start + token.length })
  }
  return spans.sort((a, b) => a.start - b.start)
}

/** The pastes whose tokens are in the text, in the order the tokens appear: the chip row. */
export function pastesInOrder(draft: Draft): Paste[] {
  return tokenSpans(draft).map((s) => draft.pastes.find((p) => p.n === s.n)!)
}

/** Drops the pastes whose tokens are no longer in the text. Numbering starts again once the draft is empty. */
function reconcile(draft: Draft): Draft {
  if (draft.text === "") return blankDraft()
  if (draft.pastes.length === 0) return draft
  const kept = new Set(tokenSpans(draft).map((s) => s.n))
  return kept.size === draft.pastes.length ? draft : { ...draft, pastes: draft.pastes.filter((p) => kept.has(p.n)) }
}

function cut(draft: Draft, span: Span): Edit {
  const text = draft.text.slice(0, span.start) + draft.text.slice(span.end)
  return { draft: reconcile({ ...draft, text, pastes: draft.pastes.filter((p) => p.n !== span.n) }), caret: span.start }
}

/** A long paste at the selection, replacing it: the token goes in, the full text is kept. */
export function insertPaste(draft: Draft, start: number, end: number, pasted: string): Edit {
  const paste: Paste = { n: draft.next, text: pasted }
  const token = pasteToken(paste)
  const text = draft.text.slice(0, start) + token + draft.text.slice(end)
  return { draft: reconcile({ text, pastes: [...draft.pastes, paste], next: draft.next + 1 }), caret: start + token.length }
}

/**
 * The textarea's text changed to `text`, with the caret now at `caret`. `inputType` is the input
 * event's: a Backspace just after a token (or a Delete just before it) takes the whole token and its
 * paste away. Any other change reconciles: a token left incomplete drops its paste and stays as text.
 */
export function change(draft: Draft, text: string, caret: number, inputType?: string): Edit {
  // A key press deletes one character at the caret; any other way of deleting leaves the rest of the token behind.
  if (text.length === draft.text.length - 1 && text === draft.text.slice(0, caret) + draft.text.slice(caret + 1)) {
    const span = tokenSpans(draft).find((s) => (inputType === "deleteContentBackward" ? s.end === caret + 1 : inputType === "deleteContentForward" && s.start === caret))
    if (span) return cut(draft, span)
  }
  return { draft: reconcile({ ...draft, text }), caret }
}

/** The chip's remove button: the paste and its token both go. */
export function removePaste(draft: Draft, n: number): Edit {
  const span = tokenSpans(draft).find((s) => s.n === n)
  if (span) return cut(draft, span)
  return { draft: reconcile({ ...draft, pastes: draft.pastes.filter((p) => p.n !== n) }), caret: draft.text.length }
}

/** The sheet's Save: the paste's text is replaced and the token's label with it. Saving nothing removes the paste. */
export function savePaste(draft: Draft, n: number, text: string): Edit {
  const edited = normalizeNewlines(text)
  if (edited === "") return removePaste(draft, n)
  const span = tokenSpans(draft).find((s) => s.n === n)
  if (!span) return { draft, caret: draft.text.length }
  const paste: Paste = { n, text: edited }
  const token = pasteToken(paste)
  return {
    draft: { ...draft, text: draft.text.slice(0, span.start) + token + draft.text.slice(span.end), pastes: draft.pastes.map((p) => (p.n === n ? paste : p)) },
    caret: span.start + token.length,
  }
}

/** The sheet's "Insert as plain text": the text takes the token's place, and the paste goes. */
export function inlinePaste(draft: Draft, n: number, text: string): Edit {
  const plain = normalizeNewlines(text)
  const span = tokenSpans(draft).find((s) => s.n === n)
  if (!span) return { draft, caret: draft.text.length }
  const next = draft.text.slice(0, span.start) + plain + draft.text.slice(span.end)
  return { draft: reconcile({ ...draft, text: next, pastes: draft.pastes.filter((p) => p.n !== n) }), caret: span.start + plain.length }
}

/** What gets sent: every token replaced, in place, by its paste's full text. Text pasted in is never read for tokens again. */
export function expand(draft: Draft): string {
  let out = ""
  let at = 0
  for (const span of tokenSpans(draft)) {
    out += draft.text.slice(at, span.start) + draft.pastes.find((p) => p.n === span.n)!.text
    at = span.end
  }
  return out + draft.text.slice(at)
}
