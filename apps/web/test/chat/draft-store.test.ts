import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { blankDraft, insertImage, insertPaste, patchImage, removeImage, type Draft } from "@/lib/chat/draft"
import { DRAFT_LIFETIME_MS, DRAFT_PREFIX, DRAFT_VERSION, SAVE_AFTER_MS, Saver, decode, encode, readDraft, sweepDrafts, unfinished, wipeDrafts, type Env, type Owner, type Store } from "@/lib/chat/draft-store"
import { imageId } from "./helpers"

const owner: Owner = { address: "t7", created: 1000 }
const KEY = `${DRAFT_PREFIX}t7`
const NOW = 10_000_000_000
const env: Env = { uid: (() => { let n = 100; return () => ++n })(), url: (id) => `http://backend/api/images/${id}` }

/** A localStorage that can be made to refuse. */
function fake() {
  const map = new Map<string, string>()
  const fails = { set: false, get: false, remove: false }
  const store: Store & { map: Map<string, string>; fails: typeof fails; writes: number } = {
    map,
    fails,
    writes: 0,
    get length() {
      return map.size
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem(key) {
      if (fails.get) throw new Error("blocked")
      return map.get(key) ?? null
    },
    setItem(key, value) {
      if (fails.set) throw new DOMException("full", "QuotaExceededError")
      store.writes++
      map.set(key, value)
    },
    removeItem(key) {
      if (fails.remove) throw new Error("blocked")
      map.delete(key)
    },
  }
  return store
}

/** What a visit before left in storage: this draft, as it was saved at `now`. */
const leave = (s: Store, o: Owner, d: Draft, now: number) => s.setItem(`${DRAFT_PREFIX}${o.address}`, JSON.stringify(encode(o, d, now)))
/** A page's saver over `s`: what it is given is written at once. */
function saving(s: Store | null, now = NOW) {
  const saver = new Saver(() => s, () => now)
  return (o: Owner, d: Draft) => {
    saver.schedule("k", o, d)
    saver.flush()
  }
}

const attach = (draft: Draft, name = "shot.png", id: string | null = null): Draft => {
  const { draft: d } = insertImage(draft, draft.text.length, draft.text.length, { uid: draft.nextImage + 500, name, url: "blob:x" })
  return id === null ? d : patchImage(d, draft.nextImage + 500, { id, progress: 1 })
}
const paste = (draft: Draft, text: string): Draft => insertPaste(draft, draft.text.length, draft.text.length, text).draft
const long = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n")

/** A draft with text, a paste and a finished image. */
const full = (): Draft => attach(paste({ ...blankDraft(), text: "look at " }, long), "cat.png", imageId(1))

describe("what is stored", () => {
  it("holds the text, the pastes and images whose token is in it, both counters, the terminal's time and the time of the save", () => {
    const d = full()
    expect(encode(owner, d, NOW)).toEqual({
      v: DRAFT_VERSION,
      created_ms: 1000,
      text: d.text,
      pastes: [{ n: 1, text: long }],
      images: [{ n: 1, id: imageId(1), name: "cat.png" }],
      next: 2,
      nextImage: 2,
      savedAt: NOW,
    })
  })

  it("is nothing for a draft with no text, no paste and no image", () => {
    expect(encode(owner, blankDraft(), NOW)).toBeNull()
  })

  it("keeps a paste whose token has left the text out: it is only kept in memory, for a token that comes back", () => {
    const d = paste({ ...blankDraft(), text: "hi " }, long)
    const cut = { ...d, text: "hi" }
    const stored = encode(owner, cut, NOW)!
    expect(stored.pastes).toEqual([])
    expect(stored.text).toBe("hi")
  })

  it("keeps an image whose marker has left the text out, the same way", () => {
    const d = attach({ ...blankDraft(), text: "see" }, "a.png", imageId(1))
    const without = removeImage(d, 1).draft
    expect(without.images).toHaveLength(1) // kept in memory
    expect(encode(owner, without, NOW)!.images).toEqual([])
  })

  it("holds an image still going up as an entry with no id, so that its marker is known on the way back", () => {
    const d = attach({ ...blankDraft(), text: "see" }, "a.png")
    expect(encode(owner, d, NOW)!.images).toEqual([{ n: 1, id: null, name: "a.png" }])
  })

  it("holds no image bytes and no object URL", () => {
    const json = JSON.stringify(encode(owner, full(), NOW))
    expect(json).not.toContain("blob:")
    expect(json).not.toContain("progress")
    expect(json).not.toContain("uid")
  })
})

describe("what comes back", () => {
  it("a draft whole: the text, the paste chips and the image chips, with the stored name and the picture's address", () => {
    const stored = encode(owner, full(), NOW)!
    const back = decode(JSON.parse(JSON.stringify(stored)), 1000, NOW + 1000, env)!
    expect(back.lost).toEqual([])
    expect(back.draft.text).toBe(stored.text)
    expect(back.draft.pastes).toEqual([{ n: 1, text: long }])
    expect(back.draft.next).toBe(2)
    expect(back.draft.nextImage).toBe(2)
    expect(back.draft.images).toHaveLength(1)
    expect(back.draft.images[0]).toMatchObject({ n: 1, name: "cat.png", id: imageId(1), url: `http://backend/api/images/${imageId(1)}`, progress: 1 })
    expect(typeof back.draft.images[0]!.uid).toBe("number")
  })

  it("an image's uid is new each time, whatever the draft was", () => {
    const stored = JSON.parse(JSON.stringify(encode(owner, full(), NOW)))
    const a = decode(stored, 1000, NOW, env)!.draft.images[0]!.uid
    const b = decode(stored, 1000, NOW, env)!.draft.images[0]!.uid
    expect(a).not.toBe(b)
  })

  it("an image that did not finish uploading loses its marker, the way a failed upload's goes, and has no chip", () => {
    const d = attach({ ...blankDraft(), text: "see" }, "a.png") // text: "see [Image #1] "
    expect(d.text).toBe("see [Image #1] ")
    const back = decode(JSON.parse(JSON.stringify(encode(owner, d, NOW))), 1000, NOW, env)!
    expect(back.lost).toEqual([1])
    expect(back.draft.text).toBe("see") // the marker and the space it came with: the way a failed upload's go
    expect(back.draft.images).toEqual([])
  })

  it("says so for each image that did not finish, in order, and keeps the ones that did", () => {
    let d = attach({ ...blankDraft(), text: "a " }, "one.png", imageId(1))
    d = attach(d, "two.png")
    d = attach(d, "three.png")
    const back = decode(JSON.parse(JSON.stringify(encode(owner, d, NOW))), 1000, NOW, env)!
    expect(back.lost).toEqual([2, 3])
    expect(back.draft.images.map((i) => i.n)).toEqual([1])
    expect(back.draft.text).toBe("a [Image #1]")
    expect(unfinished(back.lost)).toBe("Image #2 didn't finish uploading. Attach it again. Image #3 didn't finish uploading. Attach it again.")
  })

  it("a draft that was only an image going up comes back empty", () => {
    const d = attach(blankDraft(), "a.png")
    const back = decode(JSON.parse(JSON.stringify(encode(owner, d, NOW))), 1000, NOW, env)!
    expect(back.draft).toEqual(blankDraft())
    expect(back.lost).toEqual([1])
  })

  describe("is dropped when", () => {
    const good = () => JSON.parse(JSON.stringify(encode(owner, full(), NOW)))
    const back = (raw: unknown, created = 1000, now = NOW) => decode(raw, created, now, env)

    it("it is for another terminal: the same address and another created_ms", () => {
      expect(back(good())).not.toBeNull()
      expect(back(good(), 1001)).toBeNull()
    })

    it("it is of another version, or has none", () => {
      expect(back({ ...good(), v: 2 })).toBeNull()
      expect(back({ ...good(), v: 0 })).toBeNull()
      const { v: _v, ...none } = good()
      expect(back(none)).toBeNull()
    })

    it("it is older than 7 days (exactly 7 days is kept)", () => {
      expect(back(good(), 1000, NOW + DRAFT_LIFETIME_MS)).not.toBeNull()
      expect(back(good(), 1000, NOW + DRAFT_LIFETIME_MS + 1)).toBeNull()
    })

    it("it is not an object", () => {
      for (const raw of [null, undefined, "text", 7, true, [], [good()]]) expect(back(raw)).toBeNull()
    })

    it.each([
      ["text is not a string", { text: 5 }],
      ["savedAt is missing", { savedAt: undefined }],
      ["savedAt is not a number", { savedAt: "now" }],
      ["savedAt is not finite", { savedAt: null }],
      ["pastes is not a list", { pastes: {} }],
      ["images is not a list", { images: "a" }],
      ["next is not a whole number", { next: 1.5 }],
      ["next is 0", { next: 0 }],
      ["nextImage is not a number", { nextImage: "2" }],
      ["next is not above the paste's number", { next: 1 }],
      ["nextImage is not above the image's number", { nextImage: 1 }],
      ["a paste has no text", { pastes: [{ n: 1, text: "" }] }],
      ["a paste's number is 0", { pastes: [{ n: 0, text: "x" }] }],
      ["a paste's number is not a whole number", { pastes: [{ n: 1.2, text: "x" }], next: 5 }],
      ["a paste's text is not a string", { pastes: [{ n: 1, text: 4 }] }],
      ["a paste is not an object", { pastes: ["x"] }],
      ["two pastes have one number", { pastes: [{ n: 1, text: "a" }, { n: 1, text: "b" }] }],
      ["an image's id is not an image id", { images: [{ n: 1, id: "../etc/passwd", name: "a" }] }],
      ["an image's id is a number", { images: [{ n: 1, id: 5, name: "a" }] }],
      ["an image has no name", { images: [{ n: 1, id: imageId(1) }] }],
      ["an image's number is 0", { images: [{ n: 0, id: imageId(1), name: "a" }] }],
      ["an image's number is over 99", { images: [{ n: 100, id: imageId(1), name: "a" }], nextImage: 101 }],
      ["two images have one number", { images: [{ n: 1, id: imageId(1), name: "a" }, { n: 1, id: imageId(2), name: "b" }] }],
    ])("%s", (_why, patch) => {
      expect(back({ ...good(), ...patch })).toBeNull()
    })
  })
})

describe("storage", () => {
  it("writes a draft under herdr-web.draft.<address>", () => {
    const s = fake()
    saving(s)(owner, full())
    expect([...s.map.keys()]).toEqual([KEY])
    expect(JSON.parse(s.map.get(KEY)!).created_ms).toBe(1000)
  })

  it("reads back what it wrote", () => {
    const s = fake()
    const d = full()
    saving(s)(owner, d)
    const back = readDraft(s, owner, env, NOW + 5)!
    expect(back.draft.text).toBe(d.text)
    expect(back.draft.pastes).toEqual(d.pastes)
    expect(back.stored).toBe(s.map.get(KEY))
  })

  it("takes the copy out when the draft has nothing in it", () => {
    const s = fake()
    const write = saving(s)
    write(owner, full())
    write(owner, blankDraft())
    expect(s.map.size).toBe(0)
  })

  it("leaves the draft in memory, and says nothing, when storage is full", () => {
    const s = fake()
    s.fails.set = true
    expect(() => saving(s)(owner, full())).not.toThrow()
    expect(s.map.size).toBe(0)
  })

  it("takes the older copy out when it cannot write the new one: a reload must not bring back text that was changed since", () => {
    const s = fake()
    const write = saving(s)
    write(owner, { ...blankDraft(), text: "old text" })
    expect(s.map.size).toBe(1)
    s.fails.set = true
    write(owner, { ...blankDraft(), text: "new text" })
    expect(s.map.size).toBe(0)
  })

  it("does nothing, and does not throw, where there is no storage or it is blocked", () => {
    expect(() => saving(null)(owner, full())).not.toThrow()
    expect(readDraft(null, owner, env, NOW)).toBeNull()
    const s = fake()
    const write = saving(s)
    write(owner, full())
    s.fails.get = true
    s.fails.remove = true
    s.fails.set = true
    expect(readDraft(s, owner, env, NOW)).toBeNull()
    expect(() => write(owner, full())).not.toThrow()
    expect(() => write(owner, blankDraft())).not.toThrow()
    expect(() => sweepDrafts(s, NOW)).not.toThrow()
    expect(() => wipeDrafts(s)).not.toThrow()
  })

  it("reads nothing where nothing is stored", () => {
    expect(readDraft(fake(), owner, env, NOW)).toBeNull()
  })

  it.each([
    ["not JSON", "{oops"],
    ["not a draft", JSON.stringify({ hello: 1 })],
    ["of another version", JSON.stringify({ ...encode(owner, full(), NOW), v: 9 })],
    ["for another terminal", JSON.stringify({ ...encode(owner, full(), NOW), created_ms: 2 })],
    ["too old", JSON.stringify({ ...encode(owner, full(), NOW - DRAFT_LIFETIME_MS - 1) })],
  ])("a stored value that is %s is dropped, and taken out of storage", (_why, value) => {
    const s = fake()
    s.map.set(KEY, value)
    expect(readDraft(s, owner, env, NOW)).toBeNull()
    expect(s.map.has(KEY)).toBe(false)
  })

  it("a draft of another address is left alone", () => {
    const s = fake()
    leave(s, { address: "t8", created: 1000 }, full(), NOW)
    expect(readDraft(s, owner, env, NOW)).toBeNull()
    expect(s.map.has(`${DRAFT_PREFIX}t8`)).toBe(true)
  })

  describe("the sweep", () => {
    it("takes out drafts not saved for 7 days, and broken or other-version ones, and nothing else", () => {
      const s = fake()
      leave(s, { address: "fresh", created: 1 }, full(), NOW - 1000)
      leave(s, { address: "edge", created: 1 }, full(), NOW - DRAFT_LIFETIME_MS)
      leave(s, { address: "old", created: 1 }, full(), NOW - DRAFT_LIFETIME_MS - 1)
      s.map.set(`${DRAFT_PREFIX}broken`, "{")
      s.map.set(`${DRAFT_PREFIX}other`, JSON.stringify({ v: 2, savedAt: NOW }))
      s.map.set(`${DRAFT_PREFIX}empty`, "")
      s.map.set("herdr-web.theme", "dark")
      s.map.set("herdr-web.returnKey", "send")
      expect(sweepDrafts(s, NOW)).toBe(4)
      expect([...s.map.keys()].sort()).toEqual([`${DRAFT_PREFIX}edge`, `${DRAFT_PREFIX}fresh`, "herdr-web.returnKey", "herdr-web.theme"])
    })

    it("does not look at which terminal a draft is for: that is for the one that loads it", () => {
      const s = fake()
      leave(s, { address: "x", created: 99 }, full(), NOW)
      expect(sweepDrafts(s, NOW)).toBe(0)
    })
  })

  it("wipes every draft and no other key", () => {
    const s = fake()
    leave(s, owner, full(), NOW)
    leave(s, { address: "t8", created: 1 }, full(), NOW)
    s.map.set("herdr-web.theme", "dark")
    wipeDrafts(s)
    expect([...s.map.keys()]).toEqual(["herdr-web.theme"])
  })
})

describe("when drafts are written", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const make = () => {
    const s = fake()
    let now = NOW
    const saver = new Saver(() => s, () => now)
    return { s, saver, at: (t: number) => void (now = t) }
  }
  const text = (t: string): Draft => ({ ...blankDraft(), text: t })

  it("once typing has stopped for 300 ms, and not before", () => {
    const { s, saver } = make()
    saver.schedule("k", owner, text("a"))
    vi.advanceTimersByTime(SAVE_AFTER_MS - 1)
    expect(s.map.size).toBe(0)
    vi.advanceTimersByTime(1)
    expect(JSON.parse(s.map.get(KEY)!).text).toBe("a")
  })

  it("a change before then waits another 300 ms, and one write has the last text", () => {
    const { s, saver } = make()
    saver.schedule("k", owner, text("a"))
    vi.advanceTimersByTime(200)
    saver.schedule("k", owner, text("ab"))
    vi.advanceTimersByTime(200)
    expect(s.writes).toBe(0)
    vi.advanceTimersByTime(100)
    expect(s.writes).toBe(1)
    expect(JSON.parse(s.map.get(KEY)!).text).toBe("ab")
  })

  it("saves the time of the write", () => {
    const { s, saver, at } = make()
    saver.schedule("k", owner, text("a"))
    at(NOW + 777)
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    expect(JSON.parse(s.map.get(KEY)!).savedAt).toBe(NOW + 777)
  })

  it("flush writes what is waiting, now, for every key", () => {
    const { s, saver } = make()
    saver.schedule("k", owner, text("a"))
    saver.schedule("j", { address: "t8", created: 1 }, text("b"))
    saver.flush()
    expect(s.map.size).toBe(2)
    vi.advanceTimersByTime(1000)
    expect(s.writes).toBe(2) // and not again when the timers run out
  })

  it("writes a draft that was emptied as a removal", () => {
    const { s, saver } = make()
    saver.schedule("k", owner, text("a"))
    saver.flush()
    saver.schedule("k", owner, blankDraft())
    saver.flush()
    expect(s.map.size).toBe(0)
  })

  it("a held key is not written, and its copy is taken out, until it is released or cleared", () => {
    const { s, saver } = make()
    saver.schedule("k", owner, text("sent text"))
    saver.flush()
    expect(s.map.size).toBe(1)
    saver.schedule("k", owner, text("sent text again"))
    saver.hold("k", owner)
    expect(s.map.size).toBe(0)
    saver.schedule("k", owner, text("typed while it waited"))
    saver.flush()
    vi.advanceTimersByTime(1000)
    expect(s.map.size).toBe(0)
  })

  it("holding one key does not hold another", () => {
    const { s, saver } = make()
    saver.hold("k", owner)
    saver.schedule("j", { address: "t8", created: 1 }, text("b"))
    saver.flush()
    expect([...s.map.keys()]).toEqual([`${DRAFT_PREFIX}t8`])
  })

  it("a send that failed writes the draft back", () => {
    const { s, saver } = make()
    saver.hold("k", owner)
    saver.release("k", owner, text("kept"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    expect(JSON.parse(s.map.get(KEY)!).text).toBe("kept")
  })

  it("a draft a failed send gave back is written after the 300 ms, and not by a page that goes before them: the browser may have cut the send off, and the backend may have the message", () => {
    const { s, saver } = make()
    saver.hold("k", owner)
    saver.release("k", owner, text("kept"))
    saver.flush() // the page goes
    expect(s.map.size).toBe(0)
    vi.advanceTimersByTime(SAVE_AFTER_MS - 1)
    expect(s.map.size).toBe(0)
    vi.advanceTimersByTime(1)
    expect(JSON.parse(s.map.get(KEY)!).text).toBe("kept")
  })

  it("once the person types in the box again it is an ordinary draft, which a page that goes writes", () => {
    const { s, saver } = make()
    saver.hold("k", owner)
    saver.release("k", owner, text("kept"))
    saver.schedule("k", owner, text("kept and more"))
    saver.flush()
    expect(JSON.parse(s.map.get(KEY)!).text).toBe("kept and more")
  })

  it("a send that went leaves nothing: its copy is out, and nothing that was waiting is written", () => {
    const { s, saver } = make()
    saver.schedule("k", owner, text("a"))
    saver.clear("k", owner)
    saver.flush()
    vi.advanceTimersByTime(1000)
    expect(s.map.size).toBe(0)
    saver.schedule("k", owner, text("b")) // and the key is open again
    saver.flush()
    expect(s.map.size).toBe(1)
  })

  it("a send that went opens the key again, which the send had held", () => {
    const { s, saver } = make()
    saver.schedule("k", owner, text("a"))
    saver.flush()
    saver.hold("k", owner)
    saver.clear("k", owner)
    expect(s.map.size).toBe(0)
    saver.schedule("k", owner, text("the next one"))
    saver.flush()
    expect(JSON.parse(s.map.get(KEY)!).text).toBe("the next one")
  })

  it("reset forgets what is waiting and what is held, and writes nothing", () => {
    const { s, saver } = make()
    saver.schedule("k", owner, text("a"))
    saver.hold("j", { address: "t8", created: 1 })
    saver.reset()
    vi.advanceTimersByTime(1000)
    expect(s.map.size).toBe(0)
    saver.schedule("j", { address: "t8", created: 1 }, text("b"))
    saver.flush()
    expect(s.map.size).toBe(1)
  })

  it("full storage: nothing thrown, and no older copy left behind", () => {
    const { s, saver } = make()
    saver.schedule("k", owner, text("old"))
    saver.flush()
    s.fails.set = true
    saver.schedule("k", owner, text("new"))
    expect(() => saver.flush()).not.toThrow()
    expect(s.map.size).toBe(0)
  })
})

describe("two tabs of one browser, one terminal", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const text = (t: string): Draft => ({ ...blankDraft(), text: t })
  /** Two tabs: each its own Saver and clock, over one storage. */
  const tabs = () => {
    const s = fake()
    let nowA = NOW
    let nowB = NOW
    const a = new Saver(() => s, () => nowA)
    const b = new Saver(() => s, () => nowB)
    return { s, a, b, later: (ms: number) => void ((nowA += ms), (nowB += ms)) }
  }
  const textStored = (s: ReturnType<typeof fake>) => (s.map.has(KEY) ? (JSON.parse(s.map.get(KEY)!) as { text: string }).text : "GONE")

  it("another tab saves while this tab's send waits: the send succeeding leaves that draft", () => {
    const { s, a, b, later } = tabs()
    a.hold("k", owner) // this tab sends
    later(1000)
    b.schedule("k", owner, text("B's unsent words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    expect(textStored(s)).toBe("B's unsent words")
    a.clear("k", owner) // the send succeeded
    expect(textStored(s)).toBe("B's unsent words")
  })

  it("another tab saved before this tab's send starts: starting it leaves that draft, and so does its success", () => {
    const { s, a, b, later } = tabs()
    a.schedule("k", owner, text("A's own words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    later(1000)
    b.schedule("k", owner, text("B's unsent words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    a.hold("k", owner)
    expect(textStored(s)).toBe("B's unsent words")
    a.clear("k", owner)
    expect(textStored(s)).toBe("B's unsent words")
  })

  it("a tab that has saved or read nothing takes nothing out", () => {
    const { s, a, b } = tabs()
    b.schedule("k", owner, text("B's unsent words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    a.hold("k", owner)
    a.clear("k", owner)
    expect(textStored(s)).toBe("B's unsent words")
  })

  it("the copy this tab wrote is taken out when its send starts; one another tab saves after that stays when the send succeeds", () => {
    const { s, a, b, later } = tabs()
    a.schedule("k", owner, text("A's own words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    expect(textStored(s)).toBe("A's own words")
    a.hold("k", owner)
    expect(textStored(s)).toBe("GONE")
    later(1000)
    b.schedule("k", owner, text("B's unsent words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    a.clear("k", owner)
    expect(textStored(s)).toBe("B's unsent words")
  })

  it("a copy another tab writes after this tab took its own out is not this tab's, even when the two read the same", () => {
    const { s, a, b } = tabs() // both clocks are at the same time: the same words are the same text
    a.schedule("k", owner, text("the same words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    a.hold("k", owner)
    expect(textStored(s)).toBe("GONE")
    b.schedule("k", owner, text("the same words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    a.clear("k", owner)
    expect(textStored(s)).toBe("the same words")
  })

  it("reset forgets what the page wrote and read", () => {
    const { s, a } = tabs()
    a.schedule("k", owner, text("A's own words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    a.reset()
    a.hold("k", owner)
    expect(textStored(s)).toBe("A's own words")
  })

  it("a draft read at load and sent with no edit is taken out when the send starts", () => {
    const { s, a } = tabs()
    leave(s, owner, text("from a visit before"), NOW - 5000)
    a.adopt(owner, readDraft(s, owner, env, NOW)!.stored)
    a.hold("k", owner)
    expect(textStored(s)).toBe("GONE")
  })

  it("and, if it was never held, when the send succeeds", () => {
    const { s, a } = tabs()
    leave(s, owner, text("from a visit before"), NOW - 5000)
    a.adopt(owner, readDraft(s, owner, env, NOW)!.stored)
    a.clear("k", owner)
    expect(textStored(s)).toBe("GONE")
  })

  it("a draft read at load, which another tab has saved over since, is left when this tab sends", () => {
    const { s, a, b, later } = tabs()
    leave(s, owner, text("from a visit before"), NOW - 5000)
    a.adopt(owner, readDraft(s, owner, env, NOW)!.stored)
    later(1000)
    b.schedule("k", owner, text("B's unsent words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    a.hold("k", owner)
    a.clear("k", owner)
    expect(textStored(s)).toBe("B's unsent words")
  })

  it("nothing was there at load: an empty page adopts nothing, and takes out nothing that turns up", () => {
    const { s, a, b } = tabs()
    a.adopt(owner, readDraft(s, owner, env, NOW)?.stored ?? null)
    b.schedule("k", owner, text("B's unsent words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    a.hold("k", owner)
    expect(textStored(s)).toBe("B's unsent words")
  })

  it("text a tab writes replaces whatever is stored: a failed send's draft overwrites another tab's, and so does a later edit", () => {
    const { s, a, b, later } = tabs()
    a.hold("k", owner)
    b.schedule("k", owner, text("B's unsent words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    a.release("k", owner, text("A's draft, given back by a failed send"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    expect(textStored(s)).toBe("A's draft, given back by a failed send")
    later(1000)
    b.schedule("k", owner, text("B's newer words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    later(1000)
    a.schedule("k", owner, text("A's later edit"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    expect(textStored(s)).toBe("A's later edit")
  })

  it("a box left empty takes out this tab's copy, not a copy another tab saved since: the blank draft a send leaves behind included", () => {
    const { s, a, b, later } = tabs()
    a.hold("k", owner)
    b.schedule("k", owner, text("B's unsent words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    a.clear("k", owner) // the send succeeded, and the page keeps a blank draft, which it writes in its turn
    a.schedule("k", owner, blankDraft())
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    expect(textStored(s)).toBe("B's unsent words")

    later(1000)
    a.schedule("k", owner, text("A's own words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    later(1000)
    b.schedule("k", owner, text("B's newer words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    a.schedule("k", owner, blankDraft()) // A empties its box after B saved
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    expect(textStored(s)).toBe("B's newer words")
  })

  it("and the page that is going writes that blank draft the same way", () => {
    const { s, a, b } = tabs()
    a.hold("k", owner)
    b.schedule("k", owner, text("B's unsent words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    a.clear("k", owner)
    a.schedule("k", owner, blankDraft())
    a.flush() // the page goes
    expect(textStored(s)).toBe("B's unsent words")
  })

  it("a box left empty takes out the copy this tab wrote, and the copy it read at load", () => {
    const { s, a } = tabs()
    a.schedule("k", owner, text("A's own words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    a.schedule("k", owner, blankDraft())
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    expect(textStored(s)).toBe("GONE")
    leave(s, owner, text("from a visit before"), NOW - 5000)
    a.adopt(owner, readDraft(s, owner, env, NOW)!.stored)
    a.schedule("k", owner, blankDraft())
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    expect(textStored(s)).toBe("GONE")
  })

  it("storage that refuses a write, while another tab's copy is stored, leaves that copy; and takes out this tab's own", () => {
    const { s, a, b, later } = tabs()
    a.schedule("k", owner, text("A's own words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    later(1000)
    b.schedule("k", owner, text("B's unsent words"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    s.fails.set = true
    a.schedule("k", owner, text("A's words, which storage refuses"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    expect(textStored(s)).toBe("B's unsent words")

    s.fails.set = false
    later(1000)
    a.schedule("k", owner, text("A's words again"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    expect(textStored(s)).toBe("A's words again")
    s.fails.set = true
    a.schedule("k", owner, text("and refused again"))
    vi.advanceTimersByTime(SAVE_AFTER_MS)
    expect(textStored(s)).toBe("GONE")
  })

  it("what a read says it read: the text itself", () => {
    const s = fake()
    saving(s)(owner, text("kept"))
    expect(readDraft(s, owner, env, NOW)!.stored).toBe(s.map.get(KEY))
  })
})
