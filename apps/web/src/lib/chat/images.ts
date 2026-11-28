/**
 * What the composer does with a file before it goes up: the checks that refuse it, and the downscale
 * that makes a big screenshot smaller. No React. The backend checks every one of these again.
 */
import type { Capabilities } from "@herdr-web/agents/rows"
import { HEIC_TYPES, IMAGE_HEIC_MESSAGE, IMAGE_TYPE_MESSAGE, MAX_IMAGE_BYTES, isImageType } from "@herdr-web/protocol"
import { MAX_IMAGE_NUMBER, MAX_IMAGES } from "./draft"

/** The long edge, in pixels, that a picture is drawn down to when it is longer. */
export const MAX_EDGE = 2000
/** Quality for what a canvas writes as JPEG or WebP. PNG has none. */
export const QUALITY = 0.9

/** Whether a drag carries files (and not, say, selected text). */
export const hasFiles = (transfer: DataTransfer | null): boolean => transfer !== null && Array.from(transfer.types ?? []).includes("Files")

/** The file input's `accept`. */
export const ACCEPT = "image/png,image/jpeg,image/webp,image/gif"

const tooBig = (name: string): string => `${name} is over 20 MB.`
export const TOO_MANY = `A message takes at most ${MAX_IMAGES} images.`
/** More than 99 images attached to one draft over its life: the numbers are not reused, and the backend takes none above 99. */
export const OUT_OF_NUMBERS = "This message has used up its image numbers. Send it, or clear it, and attach the image again."

/** What a check needs to know of a file: a `File` has all of it. */
export interface Picked {
  name: string
  type: string
  size: number
}

const isHeic = (file: Picked): boolean => HEIC_TYPES.includes(file.type.toLowerCase()) || (file.type === "" && /\.hei[cf]$/i.test(file.name))

/**
 * Why a file cannot be attached, or null. The checks run in this order, and the first that fails is the
 * sentence. `taken` is how many images the draft holds, those added before this one in the same add included,
 * and `next` the number this one would get.
 */
export function refusal(file: Picked, taken: number, next: number): string | null {
  if (isHeic(file)) return IMAGE_HEIC_MESSAGE
  if (!isImageType(file.type)) return IMAGE_TYPE_MESSAGE
  if (file.size > MAX_IMAGE_BYTES) return tooBig(file.name)
  if (taken >= MAX_IMAGES) return TOO_MANY
  if (next > MAX_IMAGE_NUMBER) return OUT_OF_NUMBERS
  return null
}

/** Several files at once: the ones that go ahead, and the refusals as one line (the same sentence is not said twice). */
export function sortFiles<F extends Picked>(files: readonly F[], taken: number, next: number): { accepted: F[]; refusals: string | null } {
  const accepted: F[] = []
  const said = new Set<string>()
  for (const file of files) {
    const why = refusal(file, taken + accepted.length, next + accepted.length)
    if (why === null) accepted.push(file)
    else said.add(why)
  }
  return { accepted, refusals: said.size > 0 ? [...said].join(" ") : null }
}

/** Only a picture longer than the limit is drawn smaller, and a GIF never is. `animated` says a WebP has frames. */
export const needsDownscale = (type: string, width: number, height: number, animated = false): boolean => type !== "image/gif" && !animated && Math.max(width, height) > MAX_EDGE

/** The size a picture is drawn at: its long edge at the limit, the other in proportion. */
export function scaledSize(width: number, height: number): { width: number; height: number } {
  const scale = MAX_EDGE / Math.max(width, height)
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/** Whether a WebP has an `ANIM` chunk, by walking its chunk headers. `read` gives the bytes at an offset (fewer at the end of the file). */
export async function isAnimatedWebp(read: (offset: number, length: number) => Promise<Uint8Array>): Promise<boolean> {
  const head = await read(0, 12)
  const text = (b: Uint8Array, at: number) => String.fromCharCode(...b.slice(at, at + 4))
  if (head.length < 12 || text(head, 0) !== "RIFF" || text(head, 8) !== "WEBP") return false
  let at = 12
  for (let i = 0; i < 64; i++) {
    const chunk = await read(at, 8)
    if (chunk.length < 8) return false
    const name = text(chunk, 0)
    if (name === "ANIM") return true
    // The picture itself comes after ANIM, if there is one.
    if (name === "ANMF" || name === "VP8 " || name === "VP8L" || name === "ALPH") return false
    const size = new DataView(chunk.buffer, chunk.byteOffset, 8).getUint32(4, true)
    at += 8 + size + (size % 2)
  }
  return false
}

/** A picture the browser has decoded, and a way to draw it at another size. */
export interface Decoded {
  width: number
  height: number
  /** The picture at this size as a file of this type; null when the browser cannot write that. */
  scaled(width: number, height: number, type: string, quality: number): Promise<Blob | null>
  close(): void
}

/** The browser's own decoder (EXIF rotation applied), or null for a file it cannot read. */
export async function decodeImage(file: Blob): Promise<Decoded | null> {
  if (typeof createImageBitmap !== "function") return null
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" })
  } catch {
    return null
  }
  return {
    width: bitmap.width,
    height: bitmap.height,
    scaled(width, height, type, quality) {
      const canvas = document.createElement("canvas")
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext("2d")
      if (!context) return Promise.resolve(null)
      context.drawImage(bitmap, 0, 0, width, height)
      return new Promise((resolve) => canvas.toBlob(resolve, type, quality))
    },
    close: () => bitmap.close(),
  }
}

/**
 * What goes up for a file: the file itself, or the picture drawn at 2000 px on its long edge in its own type
 * (PNG stays PNG; JPEG and WebP at quality 0.9). A GIF and an animated WebP are never drawn again, and a
 * file the browser cannot decode goes up as it is. Rejects with a sentence when what would go up is over 20 MB.
 */
export async function prepare(file: File, decode: (file: Blob) => Promise<Decoded | null> = decodeImage): Promise<Blob> {
  if (file.type === "image/gif") return file
  if (file.type === "image/webp" && (await isAnimatedWebp(async (at, length) => new Uint8Array(await file.slice(at, at + length).arrayBuffer())))) return file
  const picture = await decode(file)
  if (!picture) return file
  try {
    if (!needsDownscale(file.type, picture.width, picture.height)) return file
    const { width, height } = scaledSize(picture.width, picture.height)
    const drawn = await picture.scaled(width, height, file.type, QUALITY)
    if (!drawn) return file
    if (drawn.size > MAX_IMAGE_BYTES) throw new Error(tooBig(file.name))
    return drawn
  } finally {
    picture.close()
  }
}

/**
 * The line to show above the box when the draft has images and the model it is on cannot see them (they go as file paths, which
 * the agent may not be able to open). Nothing to say when there is no image, when the model reads images, or when it is not known
 * whether it does (an older pi-live, no current model).
 */
export function blindModelWarning(models: Capabilities["models"], images: number): string | null {
  if (images === 0 || !models) return null
  const model = models.list.find((m) => m.id === models.current)
  if (!model || model.images !== false) return null
  return `${model.name} can't see images. They'll be sent as file paths, and the agent may not be able to open them.`
}
