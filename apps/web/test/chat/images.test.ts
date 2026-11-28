import { describe, expect, it, vi } from "vitest"
import { IMAGE_HEIC_MESSAGE, IMAGE_TYPE_MESSAGE, MAX_IMAGE_BYTES } from "@herdr-web/protocol"
import { ACCEPT, blindModelWarning, isAnimatedWebp, MAX_EDGE, needsDownscale, OUT_OF_NUMBERS, prepare, QUALITY, refusal, scaledSize, sortFiles, TOO_MANY, type Decoded, type Picked } from "@/lib/chat/images"

const pick = (name: string, type: string, size = 1000): Picked => ({ name, type, size })
const MB = 1024 * 1024

describe("the checks on a file, in order", () => {
  it("lets PNG, JPEG, WebP and GIF through", () => {
    for (const type of ["image/png", "image/jpeg", "image/webp", "image/gif"]) expect(refusal(pick("a", type), 0, 1)).toBeNull()
    expect(ACCEPT).toBe("image/png,image/jpeg,image/webp,image/gif")
  })
  it("1. HEIC or HEIF, by type, or by a .heic or .heif name when the type is empty", () => {
    for (const type of ["image/heic", "image/heif", "image/HEIC", "image/heic-sequence", "image/heif-sequence"]) expect(refusal(pick("a.jpg", type), 0, 1)).toBe(IMAGE_HEIC_MESSAGE)
    expect(refusal(pick("IMG_1.HEIC", ""), 0, 1)).toBe(IMAGE_HEIC_MESSAGE)
    expect(refusal(pick("IMG_1.heif", ""), 0, 1)).toBe(IMAGE_HEIC_MESSAGE)
    expect(IMAGE_HEIC_MESSAGE).toBe("HEIC images can't be sent. Export it as JPEG or PNG.")
  })
  it("2. anything else that is not PNG, JPEG, WebP or GIF, an empty type with another name included", () => {
    for (const file of [pick("a.svg", "image/svg+xml"), pick("a.txt", "text/plain"), pick("a.bmp", "image/bmp"), pick("a.pdf", "application/pdf"), pick("a", ""), pick("a.png", "")]) expect(refusal(file, 0, 1)).toBe(IMAGE_TYPE_MESSAGE)
    expect(IMAGE_TYPE_MESSAGE).toBe("Only PNG, JPEG, WebP and GIF images can be sent.")
  })
  it("3. over 20 MB as picked, by name; exactly 20 MB is fine", () => {
    expect(refusal(pick("big.png", "image/png", 20 * MB + 1), 0, 1)).toBe("big.png is over 20 MB.")
    expect(refusal(pick("big.png", "image/png", 20 * MB), 0, 1)).toBeNull()
    expect(MAX_IMAGE_BYTES).toBe(20 * MB)
  })
  it("4. five images already in the draft", () => {
    expect(refusal(pick("a.png", "image/png"), 4, 5)).toBeNull()
    expect(refusal(pick("a.png", "image/png"), 5, 6)).toBe("A message takes at most 5 images.")
    expect(TOO_MANY).toBe("A message takes at most 5 images.")
  })
  it("the first that fails is the sentence: HEIC before type, type before size, size before the count", () => {
    expect(refusal(pick("a.heic", "image/heic", 30 * MB), 5, 6)).toBe(IMAGE_HEIC_MESSAGE)
    expect(refusal(pick("a.bmp", "image/bmp", 30 * MB), 5, 6)).toBe(IMAGE_TYPE_MESSAGE)
    expect(refusal(pick("a.png", "image/png", 30 * MB), 5, 6)).toBe("a.png is over 20 MB.")
  })
  it("there is no number past 99 to give", () => {
    expect(refusal(pick("a.png", "image/png"), 0, 99)).toBeNull()
    expect(refusal(pick("a.png", "image/png"), 0, 100)).toBe(OUT_OF_NUMBERS)
  })
})

describe("several files at once", () => {
  it("lets through those that pass and says why for the others, once each", () => {
    const files = [pick("a.png", "image/png"), pick("b.heic", "image/heic"), pick("c.txt", "text/plain"), pick("d.txt", "text/plain"), pick("e.png", "image/png", 21 * MB), pick("f.jpg", "image/jpeg")]
    const { accepted, refusals } = sortFiles(files, 0, 1)
    expect(accepted.map((f) => f.name)).toEqual(["a.png", "f.jpg"])
    expect(refusals).toBe(`${IMAGE_HEIC_MESSAGE} ${IMAGE_TYPE_MESSAGE} e.png is over 20 MB.`)
  })
  it("counts those accepted before it: the sixth is refused, the first five go", () => {
    const files = Array.from({ length: 7 }, (_, i) => pick(`${i}.png`, "image/png"))
    const { accepted, refusals } = sortFiles(files, 0, 1)
    expect(accepted).toHaveLength(5)
    expect(refusals).toBe(TOO_MANY)
    const more = sortFiles(files, 3, 4)
    expect(more.accepted).toHaveLength(2)
  })
  it("has no refusals to say when all pass", () => {
    expect(sortFiles([pick("a.png", "image/png")], 0, 1)).toEqual({ accepted: [pick("a.png", "image/png")], refusals: null })
    expect(sortFiles([], 0, 1)).toEqual({ accepted: [], refusals: null })
  })
})

describe("the downscale decision", () => {
  it("draws a picture longer than 2000 px on its long edge, and leaves 2000 px alone, either way round", () => {
    expect(MAX_EDGE).toBe(2000)
    expect(needsDownscale("image/png", 2001, 100)).toBe(true)
    expect(needsDownscale("image/png", 100, 2001)).toBe(true)
    expect(needsDownscale("image/png", 2000, 2000)).toBe(false)
    expect(needsDownscale("image/jpeg", 2000, 1)).toBe(false)
    expect(needsDownscale("image/webp", 4000, 3000)).toBe(true)
  })
  it("never redraws a GIF, or a WebP that moves", () => {
    expect(needsDownscale("image/gif", 5000, 5000)).toBe(false)
    expect(needsDownscale("image/webp", 5000, 5000, true)).toBe(false)
  })
  it("draws at 2000 on the long edge and the other in proportion, at least 1", () => {
    expect(scaledSize(4000, 3000)).toEqual({ width: 2000, height: 1500 })
    expect(scaledSize(3000, 4000)).toEqual({ width: 1500, height: 2000 })
    expect(scaledSize(2001, 2001)).toEqual({ width: 2000, height: 2000 })
    expect(scaledSize(20_000, 3)).toEqual({ width: 2000, height: 1 })
  })
})

/** A WebP as bytes: RIFF, WEBP, then these chunks (each name, size and data). */
function webp(...chunks: [string, number][]): Uint8Array<ArrayBuffer> {
  const parts: number[] = []
  const word = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255]
  for (const [name, size] of chunks) {
    parts.push(...[...name].map((c) => c.charCodeAt(0)), ...word(size), ...new Array(size + (size % 2)).fill(7))
  }
  return Uint8Array.from([...[..."RIFF"].map((c) => c.charCodeAt(0)), ...word(4 + parts.length), ...[..."WEBP"].map((c) => c.charCodeAt(0)), ...parts])
}
const reader = (bytes: Uint8Array) => async (offset: number, length: number) => bytes.slice(offset, offset + length)

describe("an animated WebP", () => {
  it("has an ANIM chunk, after a VP8X chunk and whatever else comes before it", async () => {
    expect(await isAnimatedWebp(reader(webp(["VP8X", 10], ["ANIM", 6], ["ANMF", 20])))).toBe(true)
    expect(await isAnimatedWebp(reader(webp(["VP8X", 10], ["ICCP", 31], ["ANIM", 6], ["ANMF", 20])))).toBe(true)
  })
  it("is a still without one: the picture comes before any ANIM", async () => {
    expect(await isAnimatedWebp(reader(webp(["VP8X", 10], ["VP8 ", 40])))).toBe(false)
    expect(await isAnimatedWebp(reader(webp(["VP8X", 10], ["ICCP", 31], ["VP8L", 40])))).toBe(false)
    expect(await isAnimatedWebp(reader(webp(["VP8 ", 40])))).toBe(false)
    // the walk ends at the picture: what follows it is not looked at
    expect(await isAnimatedWebp(reader(webp(["VP8X", 10], ["VP8 ", 40], ["ANIM", 6])))).toBe(false)
  })
  it("is not one for a file that is not a WebP, or that ends early", async () => {
    expect(await isAnimatedWebp(reader(new TextEncoder().encode("GIF89a...........")))).toBe(false)
    expect(await isAnimatedWebp(reader(new Uint8Array()))).toBe(false)
    expect(await isAnimatedWebp(reader(webp(["VP8X", 10]).slice(0, 24)))).toBe(false)
  })
})

describe("what is uploaded for a file", () => {
  const file = (type: string, name = "shot", bytes: BlobPart[] = ["x"]) => new File(bytes, name, { type })
  function decoder(width: number, height: number, drawn: Blob | null = new Blob(["small"], { type: "image/png" })) {
    const scaled = vi.fn(async () => drawn)
    const close = vi.fn()
    const decode = vi.fn(async (): Promise<Decoded | null> => ({ width, height, scaled, close }))
    return { decode, scaled, close }
  }

  it("is the picture drawn at 2000 px, in its type, when its long edge is 2001", async () => {
    const d = decoder(2001, 1000)
    const original = file("image/png")
    const out = await prepare(original, d.decode)
    expect(out).not.toBe(original)
    expect(d.scaled).toHaveBeenCalledWith(2000, 1000, "image/png", QUALITY) // 1000 × 2000/2001, rounded
    expect(d.close).toHaveBeenCalled()
  })
  it("is the file itself at 2000 px: not drawn again", async () => {
    const d = decoder(2000, 1500)
    const original = file("image/jpeg")
    expect(await prepare(original, d.decode)).toBe(original)
    expect(d.scaled).not.toHaveBeenCalled()
    expect(d.close).toHaveBeenCalled()
  })
  it("draws JPEG and WebP at quality 0.9, each in its own type", async () => {
    for (const type of ["image/jpeg", "image/webp"]) {
      const d = decoder(3000, 3000)
      await prepare(file(type), d.decode)
      expect(d.scaled).toHaveBeenCalledWith(2000, 2000, type, 0.9)
    }
    expect(QUALITY).toBe(0.9)
  })
  it("never decodes a GIF, however big it says it is", async () => {
    const d = decoder(9000, 9000)
    const gif = file("image/gif")
    expect(await prepare(gif, d.decode)).toBe(gif)
    expect(d.decode).not.toHaveBeenCalled()
  })
  it("is an animated WebP as it is, drawn never", async () => {
    const d = decoder(9000, 9000)
    const animated = file("image/webp", "move", [webp(["VP8X", 10], ["ANIM", 6], ["ANMF", 20])])
    expect(await prepare(animated, d.decode)).toBe(animated)
    expect(d.decode).not.toHaveBeenCalled()
    const still = file("image/webp", "still", [webp(["VP8X", 10], ["VP8 ", 40])])
    await prepare(still, d.decode)
    expect(d.scaled).toHaveBeenCalled()
  })
  it("is the file as it is when the browser cannot decode it, or cannot write the drawing", async () => {
    const original = file("image/png")
    expect(await prepare(original, async () => null)).toBe(original)
    expect(await prepare(original, decoder(5000, 5000, null).decode)).toBe(original)
  })
  it("is refused as over 20 MB when the drawing still is", async () => {
    const huge = { size: 20 * MB + 1, type: "image/png" } as Blob
    await expect(prepare(file("image/png", "wall.png"), decoder(5000, 5000, huge).decode)).rejects.toThrow("wall.png is over 20 MB.")
    const d = decoder(5000, 5000, huge)
    await prepare(file("image/png", "wall.png"), d.decode).catch(() => {})
    expect(d.close).toHaveBeenCalled()
  })
})

describe("the line about a model that cannot see images (DEV-47)", () => {
  const model = (images: boolean | null, name = "Text Only") => ({ id: "p/m", name, reasoning: false, images })
  const caps = (list: ReturnType<typeof model>[], current: string | null = "p/m") => ({ list, current })
  const SENTENCE = (name: string) => `${name} can't see images. They'll be sent as file paths, and the agent may not be able to open them.`

  it("says so, with the model's name, when there is an image and the model takes text only", () => {
    expect(blindModelWarning(caps([model(false)]), 1)).toBe(SENTENCE("Text Only"))
    expect(blindModelWarning(caps([model(false, "GPT 5.4")]), 5)).toBe(SENTENCE("GPT 5.4"))
  })

  it("has nothing to say without an image", () => {
    expect(blindModelWarning(caps([model(false)]), 0)).toBeNull()
  })

  it("has nothing to say when the model sees images, or when it is not known whether it does", () => {
    expect(blindModelWarning(caps([model(true)]), 2)).toBeNull()
    expect(blindModelWarning(caps([model(null)]), 2)).toBeNull()
  })

  it("has nothing to say with no model list, no current model, or a current model that is not in the list", () => {
    expect(blindModelWarning(null, 1)).toBeNull()
    expect(blindModelWarning(caps([model(false)], null), 1)).toBeNull()
    expect(blindModelWarning(caps([model(false)], "p/other"), 1)).toBeNull()
    expect(blindModelWarning(caps([]), 1)).toBeNull()
  })

  it("is about the current model, not another one in the list", () => {
    const list = [{ ...model(true, "Sees"), id: "p/a" }, { ...model(false, "Blind"), id: "p/b" }]
    expect(blindModelWarning(caps(list, "p/a"), 1)).toBeNull()
    expect(blindModelWarning(caps(list, "p/b"), 1)).toBe(SENTENCE("Blind"))
  })
})
