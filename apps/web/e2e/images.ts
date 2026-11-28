import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import zlib from "node:zlib"
import type { CDPSession, Locator, Page } from "@playwright/test"

/** Real picture files for the specs to attach, written to one folder that is overwritten on each run. */
export const FILES = "/tmp/hw-shots/dev45-files"

const table = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc = (bytes: Buffer): number => {
  let c = 0xffffffff
  for (const b of bytes) c = table[(c ^ b) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type: string, data: Buffer): Buffer => {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, "ascii")
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, tail])
}

/** A PNG of two colours in squares, so a thumbnail and the viewer show something a person can tell from another. */
export function png(width: number, height: number, a: [number, number, number] = [214, 88, 60], b: [number, number, number] = [250, 222, 190]): Buffer {
  const row = Buffer.alloc(1 + width * 3)
  const rows: Buffer[] = []
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) row.set(((x >> 5) + (y >> 5)) & 1 ? a : b, 1 + x * 3)
    rows.push(Buffer.from(row))
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))])
}

/** A PNG of random colours, which does not shrink when it is compressed: about 3 bytes a pixel, for a picture that must be big to the byte. */
export function noise(width: number, height: number): Buffer {
  const raw = Buffer.alloc(height * (1 + width * 3))
  for (let y = 0; y < height; y++) crypto.randomFillSync(raw, y * (1 + width * 3) + 1, width * 3)
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(raw, { level: 0 })), chunk("IEND", Buffer.alloc(0))])
}

/** The width and height a PNG says it has. */
export const pngSize = (bytes: Buffer): { width: number; height: number } => ({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) })

/** A 1×1 GIF. */
export const gif = (): Buffer => Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64")

/** Write a file into FILES and give its path. */
export function file(name: string, bytes: Buffer): string {
  fs.mkdirSync(FILES, { recursive: true })
  const to = path.join(FILES, name)
  fs.writeFileSync(to, bytes)
  return to
}

/** A real paste of a picture: it goes to the clipboard as PNG and the page gets the key, as a person would. */
export async function pastePicture(page: Page, bytes: Buffer): Promise<void> {
  await page.evaluate(async (b64) => {
    const blob = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: "image/png" })
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })])
  }, bytes.toString("base64"))
  await page.keyboard.press("ControlOrMeta+V")
}

/** A point on the page: the middle of an element, or `at` from its top left corner. */
async function pointOn(target: Locator, at?: { x: number; y: number }): Promise<{ x: number; y: number }> {
  await target.scrollIntoViewIfNeeded()
  const box = await target.boundingBox()
  if (!box) throw new Error("nothing to drop on: the element is not shown")
  return at ? { x: box.x + at.x, y: box.y + at.y } : { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/**
 * A drag of files from the desktop, by the browser's own drag events (the DevTools protocol's `Input.dispatchDragEvent`): the
 * events are trusted, and the files are the ones on disk. Ends with the drop unless `drop` is false. Over the middle of `over`,
 * or at `at` from its top left corner.
 */
export async function dragFiles(page: Page, paths: string[], over: Locator, opts: { drop?: boolean; at?: { x: number; y: number } } = {}): Promise<void> {
  const cdp: CDPSession = await page.context().newCDPSession(page)
  try {
    const { x, y } = await pointOn(over, opts.at)
    const data = { items: [], files: paths, dragOperationsMask: 1 }
    await cdp.send("Input.dispatchDragEvent", { type: "dragEnter", x, y, data })
    await cdp.send("Input.dispatchDragEvent", { type: "dragOver", x, y, data })
    if (opts.drop ?? true) await cdp.send("Input.dispatchDragEvent", { type: "drop", x, y, data })
  } finally {
    await cdp.detach()
  }
}
