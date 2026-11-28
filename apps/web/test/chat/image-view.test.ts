import { describe, expect, it, vi } from "vitest"
import { imagePath } from "@herdr-web/protocol"
import { EXPIRED, imageUrl, NOT_LOADED, splitMarkers, whyNotLoaded } from "@/lib/chat/image-view"
import { imageId } from "./helpers"

const ref = (n: number, expiresAt: number | null = 1) => ({ n, id: imageId(n), expiresAt })

describe("splitMarkers", () => {
  it("is the text, whole, when there is nothing to show", () => {
    expect(splitMarkers("look at [Image #1]", undefined)).toEqual([{ kind: "text", text: "look at [Image #1]" }])
    expect(splitMarkers("look at [Image #1]", [])).toEqual([{ kind: "text", text: "look at [Image #1]" }])
    expect(splitMarkers("", [ref(1)])).toEqual([])
  })

  it("makes a part of each marker that has an entry, in place, with the text between kept as it is", () => {
    expect(splitMarkers("see [Image #1] and\n  [Image #2]!", [ref(1), ref(2)])).toEqual([
      { kind: "text", text: "see " },
      { kind: "image", ref: ref(1), marker: "[Image #1]" },
      { kind: "text", text: " and\n  " },
      { kind: "image", ref: ref(2), marker: "[Image #2]" },
      { kind: "text", text: "!" },
    ])
  })

  it("leaves a marker without an entry as text, and joins it to the text around it", () => {
    expect(splitMarkers("[Image #1] [Image #2] [Image #3]", [ref(2)])).toEqual([
      { kind: "text", text: "[Image #1] " },
      { kind: "image", ref: ref(2), marker: "[Image #2]" },
      { kind: "text", text: " [Image #3]" },
    ])
  })

  it("a marker alone, two markers side by side, and one that is there twice", () => {
    expect(splitMarkers("[Image #1]", [ref(1)])).toEqual([{ kind: "image", ref: ref(1), marker: "[Image #1]" }])
    expect(splitMarkers("[Image #1][Image #2]", [ref(1), ref(2)]).map((p) => p.kind)).toEqual(["image", "image"])
    expect(splitMarkers("[Image #1] and [Image #1]", [ref(1)]).filter((p) => p.kind === "image")).toHaveLength(2)
  })

  it("only a marker as the backend writes it: a number from 1 to 99 with no zero in front, and the brackets", () => {
    const refs = [ref(1), ref(10), ref(99)]
    for (const text of ["[Image #01]", "[Image #100]", "[Image # 1]", "[image #1]", "[Image #1", "Image #1]", "[Image #1: /tmp/x.png]", "[Image #0]"]) {
      expect(splitMarkers(text, refs)).toEqual([{ kind: "text", text }])
    }
    expect(splitMarkers("[Image #10][Image #99]", refs).map((p) => p.kind)).toEqual(["image", "image"])
  })
})

describe("splitMarkers with entries of any shape (DEV-47)", () => {
  it("takes whatever has a number, and gives the entry back as it was", () => {
    const a = { n: 1, src: "a" }
    const b = { n: 2, src: "b" }
    expect(splitMarkers("[Image #2] [Image #1]", [a, b])).toEqual([
      { kind: "image", ref: b, marker: "[Image #2]" },
      { kind: "text", text: " " },
      { kind: "image", ref: a, marker: "[Image #1]" },
    ])
  })

  it("where two entries have a number, the first is the chip", () => {
    const first = { n: 1, src: "inline" }
    const second = { n: 1, src: "file" }
    expect(splitMarkers("[Image #1]", [first, second])).toEqual([{ kind: "image", ref: first, marker: "[Image #1]" }])
  })
})

describe("where a picture is, and why it did not load", () => {
  it("the picture of an id is at the backend's address for it", () => {
    expect(imageUrl(imageId(1), "http://box:7420")).toBe(`http://box:7420${imagePath(imageId(1))}`)
  })

  it("asks with the cookie, and says expired only for a 404", async () => {
    const answer = (status: number) => vi.fn(async () => new Response(status === 404 ? JSON.stringify({ error: EXPIRED }) : "", { status }))
    const gone = answer(404)
    expect(await whyNotLoaded(imageId(1), gone as unknown as typeof fetch, "http://box:7420")).toBe("expired")
    expect(gone).toHaveBeenCalledWith(`http://box:7420${imagePath(imageId(1))}`, { credentials: "include" })
    for (const status of [200, 401, 500, 503]) expect(await whyNotLoaded(imageId(1), answer(status) as unknown as typeof fetch, "http://box:7420")).toBe("failed")
  })

  it("a backend that cannot be reached is a failure, not an expiry", async () => {
    const down = vi.fn(async () => {
      throw new TypeError("Failed to fetch")
    })
    expect(await whyNotLoaded(imageId(1), down as unknown as typeof fetch, "http://box:7420")).toBe("failed")
  })

  it("has its own sentence for each", () => {
    expect(EXPIRED).toBe("This image has expired.")
    expect(NOT_LOADED).toBe("This image could not be loaded.")
  })
})
