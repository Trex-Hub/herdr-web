/**
 * The composer's draft, without React: the text in the box, and the long pastes held out of it.
 *
 * A long paste leaves a token in the text, `[Pasted text #1 · 42 lines]`, and keeps its full text
 * here. A paste counts (a chip, its text in the sent message) only while its exact token is in the
 * text, and it is kept until the draft is emptied: a token that is cut and pasted back, or comes back
 * by undoing a delete or typing it again, is the same paste again, and the characters of a broken
 * token are plain typed text meanwhile. Numbers are not reused within a draft, so a token's
 * characters name one paste. Every function returns a new draft and where the caret goes.
 *
 * An image is the same kind of thing: `[Image #1]` in the text, and the image held beside it with
 * its own counter. Its chip is in the row for as long as its marker is in the text, and it too is
 * kept until the draft is emptied. It is not expanded on send: the marker is what is sent, with the
 * `{n, id}` of the image beside it, and the backend writes the path.
 */

export interface Paste {
  /** Counts up within a draft and is not reused. */
  n: number
  text: string
}

/** An image attached to the draft: uploaded as soon as it is added, so `id` is null until the upload is done. */
export interface Attached {
  /** Counts up within a draft, its own counter, and is not reused. It is what the marker says. */
  n: number
  /** Names this one image for as long as the page lives, for an upload's answer that comes after the draft has moved on. `n` starts again after a send. */
  uid: number
  name: string
  /** A local object URL of the file as it was picked: the chip's thumbnail. */
  url: string
  /** The upload's id, from the backend; null while it goes up. */
  id: string | null
  /** How much of it is up, 0 to 1. */
  progress: number
}

export interface Draft {
  text: string
  pastes: Paste[]
  /** The number the next paste gets. */
  next: number
  images: Attached[]
  /** The number the next image gets. */
  nextImage: number
}

/** The result of an edit: the new draft, and where the caret goes in its text. */
export interface Edit {
  draft: Draft
  caret: number
}

/** A paste is long when it is over this many lines or over this many characters. */
export const MAX_PASTE_LINES = 10
export const MAX_PASTE_CHARS = 2000

export const blankDraft = (): Draft => ({ text: "", pastes: [], next: 1, images: [], nextImage: 1 })

/** A message takes this many images, and the backend takes numbers up to this one. */
export const MAX_IMAGES = 5
export const MAX_IMAGE_NUMBER = 99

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

/** What stands for an image in the text. */
export const imageToken = (n: number): string => `[Image #${n}]`

export interface Span {
  kind: "paste" | "image"
  n: number
  start: number
  end: number
}

/**
 * Where each token, of a paste or an image, is in the text, in text order. The first occurrence of a token is
 * the token; a second copy of a paste's is typed text (a second copy of an image's is sent as the image's too).
 */
export function tokenSpans(draft: Draft): Span[] {
  const spans: Span[] = []
  const find = (kind: Span["kind"], n: number, token: string) => {
    const start = draft.text.indexOf(token)
    if (start >= 0) spans.push({ kind, n, start, end: start + token.length })
  }
  for (const paste of draft.pastes) find("paste", paste.n, pasteToken(paste))
  for (const image of draft.images) find("image", image.n, imageToken(image.n))
  return spans.sort((a, b) => a.start - b.start)
}

const spanOf = (draft: Draft, kind: Span["kind"], n: number): Span | undefined => tokenSpans(draft).find((s) => s.kind === kind && s.n === n)

/** The pastes whose tokens are in the text, in the order the tokens appear. */
export function pastesInOrder(draft: Draft): Paste[] {
  return tokenSpans(draft)
    .filter((s) => s.kind === "paste")
    .map((s) => draft.pastes.find((p) => p.n === s.n)!)
}

/** The images whose markers are in the text, in the order the markers appear. */
export function imagesInOrder(draft: Draft): Attached[] {
  return tokenSpans(draft)
    .filter((s) => s.kind === "image")
    .map((s) => draft.images.find((i) => i.n === s.n)!)
}

export type Chip = { kind: "paste"; paste: Paste } | { kind: "image"; image: Attached }

/** The chip row: a chip for each paste and image whose token is in the text, in the order the tokens appear. */
export function chipsInOrder(draft: Draft): Chip[] {
  return tokenSpans(draft).map((s): Chip => (s.kind === "paste" ? { kind: "paste", paste: draft.pastes.find((p) => p.n === s.n)! } : { kind: "image", image: draft.images.find((i) => i.n === s.n)! }))
}

/** An emptied draft forgets everything, and numbering starts again. */
const settle = (draft: Draft): Draft => (draft.text === "" ? blankDraft() : draft)

function cut(draft: Draft, span: Span): Edit {
  const text = draft.text.slice(0, span.start) + draft.text.slice(span.end)
  return { draft: settle({ ...draft, text }), caret: span.start }
}

/** A long paste at the selection, replacing it: the token goes in, the full text is kept. */
export function insertPaste(draft: Draft, start: number, end: number, pasted: string): Edit {
  const paste: Paste = { n: draft.next, text: pasted }
  const token = pasteToken(paste)
  const text = draft.text.slice(0, start) + token + draft.text.slice(end)
  return { draft: { ...draft, text, pastes: [...draft.pastes, paste], next: draft.next + 1 }, caret: start + token.length }
}

/**
 * The textarea's text changed to `text`, with the caret now at `caret`. `inputType` is the input
 * event's: a Backspace just after a token (or a Delete just before it) takes the whole token away.
 * Any other change just takes the new text: a token left incomplete is typed text from then on.
 */
export function change(draft: Draft, text: string, caret: number, inputType?: string): Edit {
  // A key press deletes one character at the caret; any other way of deleting leaves the rest of the token behind.
  if (text.length === draft.text.length - 1 && text === draft.text.slice(0, caret) + draft.text.slice(caret + 1)) {
    const span = tokenSpans(draft).find((s) => (inputType === "deleteContentBackward" ? s.end === caret + 1 : inputType === "deleteContentForward" && s.start === caret))
    if (span) return cut(draft, span)
  }
  return { draft: settle({ ...draft, text }), caret }
}

/**
 * The chip's remove button: every copy of the token goes from the text, not only the first (the next copy
 * would be the token, and the paste would still be sent). The paste is kept, and comes back if its token does.
 */
export function removePaste(draft: Draft, n: number): Edit {
  const paste = draft.pastes.find((p) => p.n === n)
  const span = spanOf(draft, "paste", n)
  if (!paste || !span) return { draft, caret: draft.text.length }
  return { draft: settle({ ...draft, text: withoutToken(draft.text, pasteToken(paste)) }), caret: span.start }
}

/** Every copy of the token goes, and again while a copy is left: taking one out can join the pieces on either side into another. */
function withoutToken(text: string, token: string): string {
  while (text.includes(token)) text = text.split(token).join("")
  return text
}

/** The image's marker goes in at the selection, replacing it, with a space on either side unless there is one already; the caret ends after it. */
export function insertImage(draft: Draft, start: number, end: number, image: Pick<Attached, "uid" | "name" | "url">): Edit {
  const attached: Attached = { ...image, n: draft.nextImage, id: null, progress: 0 }
  const before = draft.text.slice(0, start)
  const after = draft.text.slice(end)
  const lead = before !== "" && !/\s$/.test(before) ? " " : ""
  // Also at the end of the text: whatever is typed next starts a new word.
  const trail = /^\s/.test(after) ? "" : " "
  const marker = imageToken(attached.n)
  const text = before + lead + marker + trail + after
  return { draft: { ...draft, text, images: [...draft.images, attached], nextImage: draft.nextImage + 1 }, caret: before.length + lead.length + marker.length + trail.length }
}

/**
 * Every copy of the marker goes, each with one space beside it (the one after it, else the one before; at the end of
 * the text both), so that a marker the composer put in with its spaces leaves the text as it was. Again while a copy is left, as `withoutToken`.
 */
function withoutMarker(text: string, n: number): string {
  const marker = imageToken(n)
  for (let at = text.indexOf(marker); at >= 0; at = text.indexOf(marker)) {
    let start = at
    let end = at + marker.length
    if (text[end] === " ") {
      end++
      if (end === text.length && start > 0 && text[start - 1] === " ") start-- // the space the marker brought to the end of the message
    } else if (start > 0 && text[start - 1] === " ") start--
    text = text.slice(0, start) + text.slice(end)
  }
  return text
}

/** The chip's remove button: every copy of the marker goes from the text. The image is kept, and comes back if its marker does. */
export function removeImage(draft: Draft, n: number): Edit {
  const span = spanOf(draft, "image", n)
  if (!span) return { draft, caret: draft.text.length }
  return { draft: settle({ ...draft, text: withoutMarker(draft.text, n) }), caret: span.start }
}

/** An upload made progress, or finished. Nothing to change for an image the draft no longer has. */
export function patchImage(draft: Draft, uid: number, patch: Partial<Pick<Attached, "id" | "progress">>): Draft {
  if (!draft.images.some((i) => i.uid === uid)) return draft
  return { ...draft, images: draft.images.map((i) => (i.uid === uid ? { ...i, ...patch } : i)) }
}

/** An upload failed: the image is gone for good, its marker with it. */
export function dropImage(draft: Draft, uid: number): Draft {
  const image = draft.images.find((i) => i.uid === uid)
  if (!image) return draft
  return settle({ ...draft, text: withoutMarker(draft.text, image.n), images: draft.images.filter((i) => i.uid !== uid) })
}

/** Whether an image that is going to be sent is still going up. */
export const uploading = (draft: Draft): boolean => imagesInOrder(draft).some((i) => i.id === null)

/** `{n, id}` of the images to send, in marker order. Only those that are up: see `uploading`. */
export function outgoingImages(draft: Draft): { n: number; id: string }[] {
  return imagesInOrder(draft).flatMap((i) => (i.id === null ? [] : [{ n: i.n, id: i.id }]))
}

/** The sheet's Save: the paste's text is replaced and the token's label with it. Saving nothing removes the paste. */
export function savePaste(draft: Draft, n: number, text: string): Edit {
  const edited = normalizeNewlines(text)
  if (edited === "") return removePaste(draft, n)
  const span = spanOf(draft, "paste", n)
  if (!span) return { draft, caret: draft.text.length }
  const paste: Paste = { n, text: edited }
  const token = pasteToken(paste)
  return {
    draft: { ...draft, text: draft.text.slice(0, span.start) + token + draft.text.slice(span.end), pastes: draft.pastes.map((p) => (p.n === n ? paste : p)) },
    caret: span.start + token.length,
  }
}

/** The sheet's "Insert as plain text": the text takes the token's place, and the token is gone. */
export function inlinePaste(draft: Draft, n: number, text: string): Edit {
  const plain = normalizeNewlines(text)
  const span = spanOf(draft, "paste", n)
  if (!span) return { draft, caret: draft.text.length }
  const next = draft.text.slice(0, span.start) + plain + draft.text.slice(span.end)
  return { draft: settle({ ...draft, text: next }), caret: span.start + plain.length }
}

/** The draft as typed text and pastes, in order: a paste stands where its token is. Nothing empty is in it. */
function parts(draft: Draft): { text: string; paste: boolean }[] {
  const out: { text: string; paste: boolean }[] = []
  const typed = (text: string) => {
    if (text !== "") out.push({ text, paste: false })
  }
  let at = 0
  for (const span of tokenSpans(draft).filter((s) => s.kind === "paste")) {
    typed(draft.text.slice(at, span.start))
    out.push({ text: draft.pastes.find((p) => p.n === span.n)!.text, paste: true })
    at = span.end
  }
  typed(draft.text.slice(at))
  return out
}

/** Every token replaced, in place, by its paste's full text. Text pasted in is never read for tokens again. */
export function expand(draft: Draft): string {
  return parts(draft)
    .map((p) => p.text)
    .join("")
}

/**
 * What gets sent: `expand`, with the typed text trimmed at the start and the end of the message and each
 * paste sent byte for byte, its own edge whitespace included. Blank (`trim() === ""`) when there is nothing to send.
 */
export function outgoing(draft: Draft): string {
  const all = parts(draft)
  const first = all[0]
  if (first && !first.paste) first.text = first.text.trimStart()
  const last = all[all.length - 1]
  if (last && !last.paste) last.text = last.text.trimEnd()
  return all.map((p) => p.text).join("")
}
