// DEV-45: a message's `[Image #n: <path>]` is shown as `[Image #n]`, with the file's id and expiry on the row.
import fs from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { showImages, type ThreadImages } from "../src/pi/images.js"
import { buildRows } from "../src/pi/rows.js"
import { SessionLog } from "../src/pi/session-log.js"
import { IMAGE_ID, RowSchema, ThreadChangeSchema, ThreadSnapshotSchema, type Row, type ThreadChange } from "../src/rows.js"
import { appendEntries, assistantEntry, openThread, sessionHeader, state, tmpDir, userEntry } from "./helpers.js"

const DIR = "/private/tmp/herdr-web-images-501"
const A = "AAAAAAAAAAAAAAAAAAAAAA.png"
const B = "BBBBBBBBBBBBBBBBBBBBBB.jpg"
const C = "CCCCCCCCCCCCCCCCCCCCCC.webp"
/** Files the folder holds, with the time each goes. */
const folder = (files: Record<string, number | null> = { [A]: 1000, [B]: 2000, [C]: 3000 }, dir = DIR): ThreadImages => ({ dir, expiresAt: (id) => files[id] ?? null })

describe("showImages", () => {
  it("shows a marker with the path of a file in the folder as the marker the user typed, with the file and its expiry", () => {
    expect(showImages(`look [Image #1: ${DIR}/${A}] at this`, folder())).toEqual({ text: "look [Image #1] at this", imageIds: [{ n: 1, id: A, expiresAt: 1000 }] })
  })

  it("lists the images in the order they are in the text, each number once", () => {
    const text = `[Image #2: ${DIR}/${B}] then [Image #1: ${DIR}/${A}] and again [Image #2: ${DIR}/${B}]`
    const shown = showImages(text, folder())
    expect(shown.text).toBe("[Image #2] then [Image #1] and again [Image #2]")
    expect(shown.imageIds.map((i) => [i.n, i.id])).toEqual([[2, B], [1, A]])
  })

  it("gives a file that is gone an expiry of null, and still shows its marker", () => {
    expect(showImages(`[Image #1: ${DIR}/${A}]`, folder({}))).toEqual({ text: "[Image #1]", imageIds: [{ n: 1, id: A, expiresAt: null }] })
  })

  it("leaves a path outside the folder as it was written", () => {
    const outside = [
      `[Image #1: /tmp/other/${A}]`,
      `[Image #1: ${DIR}/sub/${A}]`,
      `[Image #1: ${DIR}/../${A}]`,
      `[Image #1: ${DIR}x/${A}]`,
      `[Image #1: ${DIR}//${A}]`,
      `[Image #1: ${DIR}/./${A}]`,
      `[Image #1: /${A}]`,
      `[Image #1: ${A}]`,
    ]
    for (const text of outside) expect(showImages(text, folder()), text).toEqual({ text, imageIds: [] })
  })

  it("leaves a path whose file name is not an id as it was written", () => {
    const bad = ["secret.png", "AAAAAAAAAAAAAAAAAAAAA.png", "AAAAAAAAAAAAAAAAAAAAAAA.png", `${A}.png`, "AAAAAAAAAAAAAAAAAAAAAA.heic", "AAAAAAAAAAAAAAAAAAAAAA.PNG", "AAAAAAAAAAAAAAAAAAAAA/.png"]
    for (const name of bad) {
      const text = `[Image #1: ${DIR}/${name}]`
      expect(showImages(text, folder()), name).toEqual({ text, imageIds: [] })
    }
  })

  it("leaves a marker whose number or shape is not the one the composer writes", () => {
    for (const text of [`[Image #0: ${DIR}/${A}]`, `[Image #01: ${DIR}/${A}]`, `[Image #100: ${DIR}/${A}]`, `[Image #x: ${DIR}/${A}]`, `[image #1: ${DIR}/${A}]`, `[Image #1 ${DIR}/${A}]`, `[Image #1:${DIR}/${A}]`, `Image #1: ${DIR}/${A}`, `[Image #1: ${DIR}/${A}`]) {
      expect(showImages(text, folder()), text).toEqual({ text, imageIds: [] })
    }
    expect(showImages(`[Image #99: ${DIR}/${A}]`, folder()).text).toBe("[Image #99]")
  })

  it("reads a folder whose name has characters a pattern would read: spaces, brackets, dots, a plus", () => {
    for (const dir of ["/tmp/my images/x", "/tmp/a[1]/b", "/tmp/a.b+c(d)/e$", "/tmp/a|b*c?"]) {
      expect(showImages(`[Image #1: ${dir}/${A}]`, folder({ [A]: 5 }, dir)), dir).toEqual({ text: "[Image #1]", imageIds: [{ n: 1, id: A, expiresAt: 5 }] })
      expect(showImages(`[Image #1: ${dir}x/${A}]`, folder({ [A]: 5 }, dir)).imageIds, dir).toEqual([])
    }
  })

  it("is the text as it is without a folder, and when there is no marker", () => {
    const text = `[Image #1: ${DIR}/${A}]`
    expect(showImages(text, undefined)).toEqual({ text, imageIds: [] })
    expect(showImages("nothing here", folder())).toEqual({ text: "nothing here", imageIds: [] })
    expect(showImages("", folder())).toEqual({ text: "", imageIds: [] })
  })

  it("reads text once: a marker shown is not read again", () => {
    const shown = showImages(`[Image #1: ${DIR}/${A}]`, folder())
    expect(showImages(shown.text, folder())).toEqual({ text: "[Image #1]", imageIds: [] })
  })

  it("the id pattern is the one the bridge writes", () => {
    for (const id of [A, B, C, "ab_-CD0123456789abcdef.gif"]) expect(IMAGE_ID.test(id), id).toBe(true)
  })
})

function sessionWith(...entries: unknown[]): string {
  const file = path.join(tmpDir(), "s.jsonl")
  fs.writeFileSync(file, [sessionHeader, ...entries].map((e) => JSON.stringify(e)).join("\n") + "\n")
  return file
}
const rowsOf = (file: string, images?: ThreadImages): Row[] => {
  const log = new SessionLog(file)
  log.refresh()
  return buildRows(log.branch(null).path, log.broken, false, null, images).rows
}

describe("user rows with images", () => {
  it("carry the marker as the user typed it and imageIds in text order; the images count is untouched", () => {
    const file = sessionWith(userEntry(null, `compare [Image #2: ${DIR}/${B}] with [Image #1: ${DIR}/${A}]`, "u1"))
    const [row] = rowsOf(file, folder())
    expect(row).toEqual({
      kind: "user",
      id: "u1",
      at: Date.parse("2026-11-15T10:00:00.000Z"),
      text: "compare [Image #2] with [Image #1]",
      images: 0,
      imageIds: [{ n: 2, id: B, expiresAt: 2000 }, { n: 1, id: A, expiresAt: 1000 }],
    })
    expect(RowSchema.safeParse(row).success).toBe(true)
  })

  it("have no imageIds field when there are no images, and are the same row as before without a folder", () => {
    const file = sessionWith(userEntry(null, "plain", "u1"), userEntry("u1", `[Image #1: ${DIR}/${A}]`, "u2"))
    const [plain, marked] = rowsOf(file, folder())
    expect("imageIds" in plain!).toBe(false)
    expect(marked).toMatchObject({ text: "[Image #1]" })
    const [, asWritten] = rowsOf(file)
    expect(asWritten).toMatchObject({ text: `[Image #1: ${DIR}/${A}]` })
    expect("imageIds" in asWritten!).toBe(false)
  })

  it("show a path outside the folder as written, and a file that is gone with an expiry of null", () => {
    const file = sessionWith(
      userEntry(null, `[Image #1: /tmp/elsewhere/${A}]`, "u1"),
      userEntry("u1", `[Image #1: ${DIR}/${C}]`, "u2"),
    )
    const [outside, gone] = rowsOf(file, folder({ [A]: 1000 }))
    expect(outside).toMatchObject({ text: `[Image #1: /tmp/elsewhere/${A}]` })
    expect("imageIds" in outside!).toBe(false)
    expect(gone).toMatchObject({ text: "[Image #1]", imageIds: [{ n: 1, id: C, expiresAt: null }] })
  })

  it("leave the text of the assistant and of a tool alone", () => {
    const file = sessionWith(userEntry(null, "q", "u1"), assistantEntry("u1", [{ type: "text", text: `saw [Image #1: ${DIR}/${A}]` }], "a1"))
    const rows = rowsOf(file, folder())
    expect(rows[1]).toMatchObject({ kind: "assistant", text: `saw [Image #1: ${DIR}/${A}]` })
  })
})

describe("a thread with images", () => {
  const withMessage = () => {
    const file = sessionWith(userEntry(null, `see [Image #1: ${DIR}/${A}] now`, "u1"))
    return { file, images: folder() }
  }

  it("shows the message with its marker, and the title reads [Image #1] too", () => {
    const file = sessionWith(userEntry(null, `[Image #1: ${DIR}/${A}]`, "u1"))
    const o = openThread(file, { images: folder() }, { leafId: "u1" })
    expect(o.snapshot.rows[0]).toMatchObject({ text: "[Image #1]", imageIds: [{ n: 1, id: A, expiresAt: 1000 }] })
    expect(o.snapshot.identity.title).toBe("[Image #1]")
    expect(ThreadSnapshotSchema.safeParse(o.snapshot).success).toBe(true)
  })

  it("keeps a long path out of the title: it is cut at 80 characters of what is shown", () => {
    const file = sessionWith(userEntry(null, `${"w ".repeat(30)}[Image #1: ${DIR}/${A}]`, "u1"))
    const o = openThread(file, { images: folder() }, { leafId: "u1" })
    expect(o.snapshot.identity.title).toBe(`${"w ".repeat(30)}[Image #1]`)
  })

  it("shows a message the agent took while the thread was open the same way, and the row changes when its file is swept", () => {
    const { file } = withMessage()
    const files: Record<string, number | null> = { [A]: 1000 }
    const o = openThread(file, { images: { dir: DIR, expiresAt: (id) => files[id] ?? null } }, { leafId: "u1" })
    expect(o.snapshot.rows[0]).toMatchObject({ text: "see [Image #1] now", imageIds: [{ n: 1, id: A, expiresAt: 1000 }] })
    appendEntries(file, userEntry("u1", `again [Image #2: ${DIR}/${A}]`, "u2"))
    o.thread.handle(state({ leafId: "u2" }))
    const added = o.thread.snapshot().rows
    expect(added.map((r) => r.kind === "user" && r.text)).toEqual(["see [Image #1] now", "again [Image #2]"])
    // the sweep deleted the file: the next rebuild knows
    delete files[A]
    appendEntries(file, assistantEntry("u2", [{ type: "text", text: "ok" }], "a1"))
    o.changes.length = 0
    o.thread.handle(state({ leafId: "a1" }))
    const rows = o.thread.snapshot().rows
    expect(rows[0]).toMatchObject({ imageIds: [{ n: 1, id: A, expiresAt: null }] })
    const update = o.changes.map((c) => ThreadChangeSchema.parse(c)).find((c) => c.type === "update" && c.rows?.some((r) => r.id === "u1"))
    expect(update).toBeTruthy()
  })

  it("shows a pending message with its marker and imageIds, and leaves one without images as it is", () => {
    const file = sessionWith(userEntry(null, "start", "u1"))
    const o = openThread(file, { images: folder() }, { leafId: "u1", working: true })
    o.thread.handle(state({ leafId: "u1", working: true, pending: [{ id: "p1", text: `use [Image #3: ${DIR}/${C}]`, mode: "steer" }, { id: "p2", text: "plain", mode: "followUp" }] }))
    expect(o.thread.snapshot().live.pending).toEqual([
      { id: "p1", text: "use [Image #3]", mode: "steer", imageIds: [{ n: 3, id: C, expiresAt: 3000 }] },
      { id: "p2", text: "plain", mode: "followUp" },
    ])
    expect(ThreadSnapshotSchema.safeParse(o.thread.snapshot()).success).toBe(true)
  })

  it("shows pending text as it is written without a folder", () => {
    const file = sessionWith(userEntry(null, "start", "u1"))
    const o = openThread(file, {}, { leafId: "u1", working: true })
    const text = `use [Image #3: ${DIR}/${C}]`
    o.thread.handle(state({ leafId: "u1", working: true, pending: [{ id: "p1", text, mode: "steer" }] }))
    expect(o.thread.snapshot().live.pending).toEqual([{ id: "p1", text, mode: "steer" }])
  })
})
