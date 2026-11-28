// DEV-47: a message that went to pi with its images inside shows `[Image #n]` chips for them, and the thread hands the images out.
import fs from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { inlineImages, withoutNotes, type ThreadImages } from "../src/pi/images.js"
import { buildRows } from "../src/pi/rows.js"
import { SessionLog } from "../src/pi/session-log.js"
import { RowSchema, ThreadSnapshotSchema, type Row } from "../src/rows.js"
import { assistantEntry, openThread, sessionHeader, state, tmpDir, userEntry } from "./helpers.js"

const DIR = "/private/tmp/herdr-web-images-501"
const A = "AAAAAAAAAAAAAAAAAAAAAA.png"
const folder: ThreadImages = { dir: DIR, expiresAt: (id) => (id === A ? 1000 : null) }

const RESIZED = "[Image: original 4000x3000, displayed at 2000x1500. Multiply coordinates by 2.00 to map to original image.]"
const CONVERTED = "[Image converted from image/webp to image/png.]"
const OMITTED = "[Image omitted: could not be converted to a supported inline image format.]"
const TOO_BIG = "[Image omitted: could not be resized below the inline image size limit.]"

const img = (data: string) => ({ type: "image", data, mimeType: "image/png" })
/** A user entry as pi stores a message sent with `content`: the text, then the image blocks. */
function withImages(parentId: string | null, text: string, datas: string[], id: string) {
  return { type: "message", id, parentId, timestamp: "2026-11-15T10:00:00.000Z", message: { role: "user", content: [{ type: "text", text }, ...datas.map(img)], timestamp: 1 } }
}
function write(...entries: unknown[]): string {
  const file = path.join(tmpDir(), "s.jsonl")
  fs.writeFileSync(file, [sessionHeader, ...entries].map((e) => JSON.stringify(e) + "\n").join(""))
  return file
}
function rowsOf(file: string, images: ThreadImages | undefined = folder) {
  const log = new SessionLog(file)
  log.refresh()
  const built = buildRows(log.branch(null).path, log.broken, false, null, images)
  return { ...built, user: (id: string) => built.rows.find((r: Row) => r.id === id) as Extract<Row, { kind: "user" }> }
}

describe("withoutNotes", () => {
  it.each([
    ["a resize note", `look\n\n${RESIZED}`, "look"],
    ["a conversion note", `look\n\n${CONVERTED}`, "look"],
    ["an omitted note", `look\n\n${OMITTED}`, "look"],
    ["the other omitted note", `look\n\n${TOO_BIG}`, "look"],
    ["several notes, one per line", `look\n\n${RESIZED}\n${CONVERTED}\n${OMITTED}`, "look"],
    ["a note and nothing before it", `\n\n${RESIZED}`, ""],
    ["a fractional scale", "x\n\n[Image: original 3000x2000, displayed at 2000x1333. Multiply coordinates by 1.50 to map to original image.]", "x"],
  ])("takes off %s", (_why, text, expected) => {
    expect(withoutNotes(text)).toBe(expected)
  })

  it.each([
    ["text with no blank line", "see [Image omitted: x]"],
    ["a note with no blank line before it", `look\n${RESIZED}`],
    ["a last block that is a note and something else", `look\n\n${RESIZED}\nand more`],
    ["a last block that is something else and a note", `look\n\nnice\n${RESIZED}`],
    ["a last block that only starts like a note", "look\n\n[Image: of my cat]"],
    ["a conversion note with words after it", `look\n\n${CONVERTED} thanks`],
    ["an omitted note right after a letter, with no blank line", "a[Image omitted: x]"],
    ["a note that is not the last block", `look\n\n${RESIZED}\n\nmore`],
    ["a last block with a note and trailing text on its line", `look\n\n${RESIZED} thanks`],
    ["a note with another bracket after", `look\n\n${OMITTED}]`],
    ["text with no notes", "just words"],
    ["nothing", ""],
  ])("leaves %s", (_why, text) => {
    expect(withoutNotes(text)).toBe(text)
  })

  it("takes off only the last block, whatever stands before it", () => {
    expect(withoutNotes(`a\n\n${OMITTED}\n\nb\n\n${RESIZED}`)).toBe(`a\n\n${OMITTED}\n\nb`)
  })
})

describe("which markers are chips", () => {
  it("is each marker of a message whose markers are exactly 1 to the number of images, in the order they first appear", () => {
    expect(inlineImages("a [Image #2] b [Image #1]", 2)).toEqual([{ n: 2, index: 1 }, { n: 1, index: 0 }])
    expect(inlineImages("[Image #1]", 1)).toEqual([{ n: 1, index: 0 }])
    expect(inlineImages("[Image #1] [Image #2] [Image #3]", 3)).toEqual([{ n: 1, index: 0 }, { n: 2, index: 1 }, { n: 3, index: 2 }])
  })

  it("lists a marker that is written twice once", () => {
    expect(inlineImages("[Image #1] and [Image #1] again", 1)).toEqual([{ n: 1, index: 0 }])
    expect(inlineImages("[Image #2] [Image #1] [Image #2]", 2)).toEqual([{ n: 2, index: 1 }, { n: 1, index: 0 }])
  })

  it.each([
    ["pi dropped an image: two markers, one block", "[Image #1] [Image #2]", 1],
    ["a marker is missing: one marker, two blocks", "[Image #1]", 2],
    ["a gap in the numbers", "[Image #1] [Image #3]", 2],
    ["numbers that do not start at 1", "[Image #2] [Image #3]", 2],
    ["a marker of one image numbered 3 (typed in pi's own terminal)", "[Image #3]", 1],
    ["no marker at all", "no markers", 1],
    ["no images", "[Image #1]", 0],
    ["one marker too many, written twice with another number", "[Image #1] [Image #1] [Image #4]", 2],
  ])("is none when %s", (_why, text, blocks) => {
    expect(inlineImages(text, blocks)).toBeUndefined()
  })

  it("does not take a marker that is not one: #0, #100, #01, a word, a path", () => {
    for (const text of ["[Image #0]", "[Image #100]", "[Image #01]", "[Image #a]", "[Image #1: /tmp/x.png]", "Image #1", "[image #1]", "[Image #1 ]"]) {
      expect(inlineImages(text, 1), text).toBeUndefined()
    }
  })
})

describe("user rows of a session with images inside the messages", () => {
  it("gets the chips in the order of the markers, and no imageIds", () => {
    const file = write(withImages(null, "[Image #2] then [Image #1]", ["AA", "BB"], "u1"))
    const row = rowsOf(file).user("u1")
    expect(row).toMatchObject({ kind: "user", text: "[Image #2] then [Image #1]", images: 2, inlineImages: [{ n: 2, index: 1 }, { n: 1, index: 0 }] })
    expect("imageIds" in row).toBe(false)
    expect(RowSchema.safeParse(row).success).toBe(true)
  })

  it("takes pi's notes off the text, and still gets its chips", () => {
    const file = write(withImages(null, `see [Image #1]\n\n${RESIZED}\n${CONVERTED}`, ["AA"], "u1"))
    expect(rowsOf(file).user("u1")).toMatchObject({ text: "see [Image #1]", images: 1, inlineImages: [{ n: 1, index: 0 }] })
  })

  it("takes the note off a message that is only its images", () => {
    const file = write(withImages(null, `[Image #1] [Image #2]\n\n${RESIZED}\n${OMITTED}`, ["AA", "BB"], "u1"))
    expect(rowsOf(file).user("u1")).toMatchObject({ text: "[Image #1] [Image #2]", inlineImages: [{ n: 1, index: 0 }, { n: 2, index: 1 }] })
  })

  it("keeps a last paragraph that is not a note", () => {
    const file = write(withImages(null, "see [Image #1]\n\n[Image: my own words]", ["AA"], "u1"))
    expect(rowsOf(file).user("u1").text).toBe("see [Image #1]\n\n[Image: my own words]")
  })

  it("has no chips when pi dropped an image: two markers, one block, and the note says why", () => {
    const file = write(withImages(null, `[Image #1] and [Image #2]\n\n${OMITTED}`, ["BB"], "u1"))
    const row = rowsOf(file).user("u1")
    expect(row.text).toBe("[Image #1] and [Image #2]")
    expect(row.images).toBe(1)
    expect("inlineImages" in row).toBe(false)
  })

  it("has no chips for a message typed in pi's terminal, whose markers are pi's own", () => {
    const file = write(withImages(null, "what is [Image #3]?", ["AA"], "u1"), withImages("u1", "no markers", ["AA"], "u2"))
    const { user } = rowsOf(file)
    expect("inlineImages" in user("u1")).toBe(false)
    expect("inlineImages" in user("u2")).toBe(false)
  })

  it("has none for a message without images or markers", () => {
    const file = write(userEntry(null, "just words", "u1"))
    const row = rowsOf(file).user("u1")
    expect(row).toMatchObject({ text: "just words", images: 0 })
    expect("inlineImages" in row).toBe(false)
  })

  it("has none for a message without images, even one that writes a marker", () => {
    const file = write(userEntry(null, "I typed [Image #1] myself", "u1"))
    const row = rowsOf(file).user("u1")
    expect(row).toMatchObject({ text: "I typed [Image #1] myself", images: 0 })
    expect("inlineImages" in row).toBe(false)
  })

  it("does not take notes off a message without images, whatever it looks like", () => {
    const text = `see this\n\n${RESIZED}`
    expect(rowsOf(write(userEntry(null, text, "u1"))).user("u1").text).toBe(text)
  })

  it("shows the two kinds of message of one session each its own way, the paths with their ids and the inline ones with chips", () => {
    const file = write(
      userEntry(null, `by paths [Image #1: ${DIR}/${A}]`, "u1"),
      assistantEntry("u1", [{ type: "text", text: "seen" }], "a1"),
      withImages("a1", "inline [Image #1]", ["AA"], "u2"),
    )
    const { user } = rowsOf(file)
    expect(user("u1")).toMatchObject({ text: "by paths [Image #1]", images: 0, imageIds: [{ n: 1, id: A, expiresAt: 1000 }] })
    expect("inlineImages" in user("u1")).toBe(false)
    expect(user("u2")).toMatchObject({ text: "inline [Image #1]", images: 1, inlineImages: [{ n: 1, index: 0 }] })
    expect("imageIds" in user("u2")).toBe(false)
  })

  it("is one kind or the other: a path marker into the folder next to an image block gives the file's chip, and no inline one", () => {
    // Typed by hand (or kept from an earlier message): the text names a file of the folder, and the message also carries a block.
    const file = write(withImages(null, `see [Image #1: ${DIR}/${A}]`, ["AA"], "u1"))
    const row = rowsOf(file).user("u1")
    expect(row).toMatchObject({ text: "see [Image #1]", images: 1, imageIds: [{ n: 1, id: A, expiresAt: 1000 }] })
    expect("inlineImages" in row).toBe(false)
    expect(RowSchema.safeParse(row).success).toBe(true)
  })

  it("is one kind or the other when the numbers do not agree either: a path marker and an inline-looking one", () => {
    const file = write(withImages(null, `[Image #1] and [Image #2: ${DIR}/${A}]`, ["AA", "BB"], "u1"))
    const row = rowsOf(file).user("u1")
    expect(row).toMatchObject({ text: "[Image #1] and [Image #2]", images: 2, imageIds: [{ n: 2, id: A, expiresAt: 1000 }] })
    expect("inlineImages" in row).toBe(false)
  })

  it("keeps the path marker as written when it is outside the folder, and then the blocks may be chips", () => {
    const file = write(withImages(null, "see [Image #1: /elsewhere/AAAAAAAAAAAAAAAAAAAAAA.png] and [Image #2]", ["AA", "BB"], "u1"))
    const row = rowsOf(file).user("u1")
    expect(row.text).toBe("see [Image #1: /elsewhere/AAAAAAAAAAAAAAAAAAAAAA.png] and [Image #2]")
    expect("imageIds" in row).toBe(false)
    expect("inlineImages" in row).toBe(false) // the numbers are {2} for two blocks: not 1 to 2
  })

  it("does not need the image folder: the chips are the same without one", () => {
    const file = write(withImages(null, "a [Image #1]", ["AA"], "u1"))
    expect(rowsOf(file, undefined).user("u1")).toMatchObject({ inlineImages: [{ n: 1, index: 0 }] })
  })

  it("counts only image blocks, not text or other blocks, towards the markers", () => {
    const entry = { type: "message", id: "u1", parentId: null, timestamp: "2026-11-15T10:00:00.000Z", message: { role: "user", content: [{ type: "text", text: "[Image #1] [Image #2]" }, { type: "text", text: "more" }, img("AA"), { type: "audio", data: "x" }, img("BB")], timestamp: 1 } }
    expect(rowsOf(write(entry)).user("u1")).toMatchObject({ text: "[Image #1] [Image #2]\nmore", images: 2, inlineImages: [{ n: 1, index: 0 }, { n: 2, index: 1 }] })
  })

  it("takes the image blocks of a user row, and only of user rows that have some", () => {
    const file = write(
      userEntry(null, "plain", "u0"),
      withImages("u0", "[Image #1]", ["AA"], "u1"),
      assistantEntry("u1", [{ type: "text", text: "seen" }], "a1"),
    )
    const { imageEntry } = rowsOf(file)
    expect([...imageEntry.keys()]).toEqual(["u1"])
  })
})

describe("the images of a thread", () => {
  const open = () => {
    const file = write(userEntry(null, "plain", "u0"), withImages("u0", "[Image #1] [Image #2]", ["AAAA", "BBBB"], "u1"), assistantEntry("u1", [{ type: "text", text: "seen" }], "a1"))
    return openThread(file, { images: folder }, { leafId: "a1" }).thread
  }

  it("hands out the base64 of the image block of a user row, counting image blocks from 0", () => {
    const thread = open()
    expect(thread.inlineImage("u1", 0)).toBe("AAAA")
    expect(thread.inlineImage("u1", 1)).toBe("BBBB")
  })

  it("has none past the last image, before the first, or for a number that is not an index", () => {
    const thread = open()
    expect(thread.inlineImage("u1", 2)).toBeNull()
    expect(thread.inlineImage("u1", -1)).toBeNull()
    expect(thread.inlineImage("u1", 0.5)).toBeNull()
    expect(thread.inlineImage("u1", Number.NaN)).toBeNull()
  })

  it("has none for a row without images, a row of another kind, or a row that is not there", () => {
    const thread = open()
    for (const row of ["u0", "a1", "a1.0", "nope", "", "__proto__", "constructor"]) expect(thread.inlineImage(row, 0), row).toBeNull()
  })

  it("hands out the images of a message that has no chips too: the chips are for the markers, the images are the message's", () => {
    const file = write(withImages(null, "[Image #1] and [Image #2]", ["AAAA"], "u1"))
    const { thread } = openThread(file, {}, { leafId: "u1" })
    expect("inlineImages" in thread.snapshot().rows[0]!).toBe(false)
    expect(thread.inlineImage("u1", 0)).toBe("AAAA")
  })

  it("has none for a block that holds no data", () => {
    const entry = { type: "message", id: "u1", parentId: null, timestamp: "2026-11-15T10:00:00.000Z", message: { role: "user", content: [{ type: "text", text: "[Image #1]" }, { type: "image", mimeType: "image/png" }, { type: "image", data: 5 }], timestamp: 1 } }
    const thread = openThread(write(entry), {}, { leafId: "u1" }).thread
    expect(thread.inlineImage("u1", 0)).toBeNull()
    expect(thread.inlineImage("u1", 1)).toBeNull()
  })

  it("follows the session: a row the branch no longer has gives none", () => {
    const file = write(userEntry(null, "plain", "u0"), withImages("u0", "[Image #1]", ["AAAA"], "u1"), userEntry("u0", "other branch", "u2"))
    const thread = openThread(file, {}, { leafId: "u2" }).thread
    expect(thread.inlineImage("u1", 0)).toBeNull()
  })

  it("is in the snapshot's rows with its chips, and the snapshot is valid", () => {
    const file = write(withImages(null, "[Image #2] [Image #1]", ["AAAA", "BBBB"], "u1"))
    const { thread } = openThread(file, {}, { leafId: "u1" })
    const snapshot = thread.snapshot()
    expect(snapshot.rows[0]).toMatchObject({ inlineImages: [{ n: 2, index: 1 }, { n: 1, index: 0 }] })
    expect(ThreadSnapshotSchema.safeParse(snapshot).success).toBe(true)
    expect(JSON.stringify(snapshot)).not.toContain("AAAA")
  })
})

describe("a message waiting its turn", () => {
  it("shows an inline message's text as pi-live has it: plain markers, no chips", () => {
    const file = write(userEntry(null, "start", "u1"))
    const o = openThread(file, { images: folder }, { leafId: "u1", working: true })
    o.thread.handle(state({ leafId: "u1", working: true, pending: [{ id: "p1", text: "look [Image #1] and [Image #2]", mode: "steer" }] }))
    expect(o.thread.snapshot().live.pending).toEqual([{ id: "p1", text: "look [Image #1] and [Image #2]", mode: "steer" }])
  })

  it("still shows a message that went by paths with its chips", () => {
    const file = write(userEntry(null, "start", "u1"))
    const o = openThread(file, { images: folder }, { leafId: "u1", working: true })
    o.thread.handle(state({ leafId: "u1", working: true, pending: [{ id: "p1", text: `use [Image #1: ${DIR}/${A}]`, mode: "steer" }] }))
    expect(o.thread.snapshot().live.pending).toEqual([{ id: "p1", text: "use [Image #1]", mode: "steer", imageIds: [{ n: 1, id: A, expiresAt: 1000 }] }])
  })

  it("has the chips once pi takes it up, from the session file", () => {
    const file = write(userEntry(null, "start", "u1"))
    const o = openThread(file, { images: folder }, { leafId: "u1", working: true })
    o.thread.handle(state({ leafId: "u1", working: true, pending: [{ id: "p1", text: "look [Image #1]", mode: "steer" }] }))
    fs.appendFileSync(file, JSON.stringify(withImages("u1", "look [Image #1]", ["AAAA"], "u2")) + "\n")
    o.thread.handle(state({ leafId: "u2", working: true, pending: [] }))
    const snapshot = o.thread.snapshot()
    expect(snapshot.live.pending).toEqual([])
    expect(snapshot.rows.find((r) => r.id === "u2")).toMatchObject({ inlineImages: [{ n: 1, index: 0 }] })
  })
})
