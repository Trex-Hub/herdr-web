// Images the user attached, as a thread shows them. The bridge writes the file's path into the message so the agent can read it
// (`[Image #1: /tmp/herdr-web-images-501/<id>.png]`); the thread shows the marker the user typed (`[Image #1]`) and says which
// file it was, so the browser can show it. A path anywhere but the bridge's own folder is left as written.
import { IMAGE_ID, type ImageRef, type InlineImage } from "../rows.js"

/** Where the bridge keeps uploaded images, and when each goes. */
export interface ThreadImages {
  /** The folder as the agent was told it: absolute, symbolic links resolved. */
  dir: string
  /** When the file `id` is deleted (ms since epoch), counted from the file's own date; null when it is gone. */
  expiresAt(id: string): number | null
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** `[Image #n: <dir>/<id>]`, the ids being the ones the bridge makes (what is between `^` and `$` of IMAGE_ID). */
function markerIn(dir: string): RegExp {
  return new RegExp(`\\[Image #(?<n>[1-9]\\d?): ${escaped(dir)}/(?<id>${IMAGE_ID.source.slice(1, -1)})\\]`, "g")
}

/**
 * `text` with each `[Image #n: <path>]` whose path is an id-named file directly in the folder shown as `[Image #n]`, and the images
 * in the order they first appear (a number is listed once). Without a folder the text is left as it is.
 */
export function showImages(text: string, images: ThreadImages | undefined): { text: string; imageIds: ImageRef[] } {
  if (!images || !text.includes("[Image #")) return { text, imageIds: [] }
  const found = new Map<number, ImageRef>()
  const shown = text.replace(markerIn(images.dir), (_all, ...rest) => {
    const { n, id } = rest[rest.length - 1] as { n: string; id: string }
    if (!found.has(Number(n))) found.set(Number(n), { n: Number(n), id, expiresAt: images.expiresAt(id) })
    return `[Image #${n}]`
  })
  return { text: shown, imageIds: [...found.values()] }
}

/**
 * The notes pi appends to a message when it prepares its images (pi 1.6.1): a blank line, then one note per line.
 *   `[Image: original WxH, displayed at WxH. Multiply coordinates by S to map to original image.]`  dist/utils/image-resize.js:96
 *   `[Image converted from X to Y.]`                                                                 dist/utils/image-process.js:39
 *   `[Image omitted: could not be converted …]`, `[Image omitted: could not be resized …]`           dist/utils/image-process.js:47, :55
 * appended as `${text}\n\n${notes.join("\n")}` in dist/core/agent-session.js:1577 (a prompt) and :1924 (a queued message).
 */
const NOTES: readonly RegExp[] = [
  /^\[Image: original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by \d+(?:\.\d+)? to map to original image\.\]$/,
  /^\[Image converted from [^\]\n]+ to [^\]\n]+\.\]$/,
  /^\[Image omitted: [^\]\n]+\]$/,
]

/** `text` without its last blank-line-separated block when every line of it is one of pi's notes; anything else stays. */
export function withoutNotes(text: string): string {
  const cut = text.lastIndexOf("\n\n")
  if (cut < 0) return text
  return text
    .slice(cut + 2)
    .split("\n")
    .every((line) => NOTES.some((note) => note.test(line)))
    ? text.slice(0, cut)
    : text
}

/**
 * The chips of a message that went with `blocks` image blocks: each `[Image #n]` of `text` is the chip for block n - 1, in the order
 * the markers first appear. Only when the distinct numbers of the markers are exactly 1 to `blocks`: pi drops an image it cannot use
 * and the ones after it move up, and a message typed in pi's terminal has markers of its own, so any other count means a marker
 * may name the wrong image, and there are no chips.
 */
export function inlineImages(text: string, blocks: number): InlineImage[] | undefined {
  if (blocks < 1) return undefined
  const numbers: number[] = []
  for (const match of text.matchAll(/\[Image #([1-9]\d?)\]/g)) {
    const n = Number(match[1])
    if (!numbers.includes(n)) numbers.push(n)
  }
  if (numbers.length !== blocks || numbers.some((n) => n > blocks)) return undefined
  return numbers.map((n) => ({ n, index: n - 1 }))
}
