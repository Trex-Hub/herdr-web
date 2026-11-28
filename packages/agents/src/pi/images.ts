// Images the user attached, as a thread shows them. The bridge writes the file's path into the message so the agent can read it
// (`[Image #1: /tmp/herdr-web-images-501/<id>.png]`); the thread shows the marker the user typed (`[Image #1]`) and says which
// file it was, so the browser can show it. A path anywhere but the bridge's own folder is left as written.
import { IMAGE_ID, type ImageRef } from "../rows.js"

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
