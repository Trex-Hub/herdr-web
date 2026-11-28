/**
 * The composer's draft kept across a reload, without React: what goes into localStorage, what comes back from it, and
 * when it is written.
 *
 * One key for each terminal, `herdr-web.draft.<address>`. The value holds the text, the long pastes and the images whose
 * token is in it (the same rule as for what is sent), both counters, the terminal's `created_ms` and the time it was
 * saved. Image bytes are never stored, only the id the backend gave. A draft goes back only into the terminal with the same
 * address and the same `created_ms`: an address alone can name another terminal when this origin later talks to another
 * core, and a draft must never land in another agent's box.
 *
 * Nothing here throws: storage that is blocked or full leaves the draft in memory, with nothing said.
 */
import { IMAGE_ID } from "@herdr-web/protocol"
import { dropImage, MAX_IMAGE_NUMBER, tokenSpans, type Attached, type Draft } from "@/lib/chat/draft"

export const DRAFT_PREFIX = "herdr-web.draft."
export const DRAFT_VERSION = 1
/** A draft not saved for this long is dropped. */
export const DRAFT_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000
/** A draft is written once typing has stopped for this long. */
export const SAVE_AFTER_MS = 300

/** Whose draft it is. */
export interface Owner {
  address: string
  created: number
}

export interface Stored {
  v: typeof DRAFT_VERSION
  created_ms: number
  text: string
  pastes: { n: number; text: string }[]
  /** `id` is null for an image that was still going up when this was written. */
  images: { n: number; id: string | null; name: string }[]
  next: number
  nextImage: number
  savedAt: number
}

export type Store = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">

/** The page's localStorage, or null where there is none (the server) or it is blocked. */
export function browserStorage(): Store | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage
  } catch {
    return null
  }
}

const keyOf = (address: string): string => `${DRAFT_PREFIX}${address}`

/** What is kept of a draft, or null when there is nothing to keep: no text, no paste, no image. */
export function encode(owner: Owner, draft: Draft, now: number): Stored | null {
  const spans = tokenSpans(draft)
  const inText = (kind: "paste" | "image", n: number) => spans.some((s) => s.kind === kind && s.n === n)
  const pastes = draft.pastes.filter((p) => inText("paste", p.n)).map(({ n, text }) => ({ n, text }))
  const images = draft.images.filter((i) => inText("image", i.n)).map(({ n, id, name }) => ({ n, id, name }))
  if (draft.text === "" && pastes.length === 0 && images.length === 0) return null
  return { v: DRAFT_VERSION, created_ms: owner.created, text: draft.text, pastes, images, next: draft.next, nextImage: draft.nextImage, savedAt: now }
}

/** What reading a stored draft needs from the page. */
export interface Env {
  /** A new `uid` for an image. */
  uid(): number
  /** Where the picture of an image is fetched from. */
  url(id: string): string
}

export interface Restored {
  draft: Draft
  /** The numbers of the images that did not finish uploading: their markers are out of the text, and the draft has no entry for them. */
  lost: number[]
}

/** A draft read from storage, with the text it was read from: that copy is this page's to take out when its message goes. */
export interface Loaded extends Restored {
  stored: string
}

/** What the error line says of images that did not finish uploading. */
export function unfinished(lost: number[]): string {
  return lost.map((n) => `Image #${n} didn't finish uploading. Attach it again.`).join(" ")
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)
const isInt = (value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): value is number => typeof value === "number" && Number.isInteger(value) && value >= min && value <= max

/** The draft a stored value holds, or null when it is not for this terminal, is too old, or is not a draft of this version. */
export function decode(raw: unknown, created: number, now: number, env: Env): Restored | null {
  if (!isObject(raw) || raw.v !== DRAFT_VERSION || raw.created_ms !== created) return null
  const { text, savedAt, pastes, images, next, nextImage } = raw
  if (typeof text !== "string" || typeof savedAt !== "number" || !Number.isFinite(savedAt) || now - savedAt > DRAFT_LIFETIME_MS) return null
  if (!Array.isArray(pastes) || !Array.isArray(images) || !isInt(next, 1) || !isInt(nextImage, 1)) return null
  const held: Draft["pastes"] = []
  for (const p of pastes) {
    if (!isObject(p) || !isInt(p.n, 1) || typeof p.text !== "string" || p.text === "" || held.some((h) => h.n === p.n)) return null
    held.push({ n: p.n, text: p.text })
  }
  const attached: { stored: { n: number; id: string | null; name: string }; image: Attached }[] = []
  for (const i of images) {
    if (!isObject(i) || !isInt(i.n, 1, MAX_IMAGE_NUMBER) || typeof i.name !== "string" || attached.some((a) => a.stored.n === i.n)) return null
    if (i.id !== null && !(typeof i.id === "string" && IMAGE_ID.test(i.id))) return null
    const stored = { n: i.n, id: i.id as string | null, name: i.name }
    attached.push({ stored, image: { n: stored.n, uid: env.uid(), name: stored.name, url: stored.id === null ? "" : env.url(stored.id), id: stored.id, progress: stored.id === null ? 0 : 1 } })
  }
  // A counter is above every number it has handed out, or the next paste or image would be given a number that is taken.
  if (held.some((p) => p.n >= next) || attached.some((a) => a.stored.n >= nextImage)) return null
  let draft: Draft = { text, pastes: held, next, images: attached.map((a) => a.image), nextImage }
  const lost: number[] = []
  for (const { stored, image } of attached) {
    if (stored.id !== null) continue
    draft = dropImage(draft, image.uid)
    lost.push(stored.n)
  }
  return { draft, lost: lost.sort((a, b) => a - b) }
}

export function removeDraft(storage: Store | null, address: string): void {
  try {
    storage?.removeItem(keyOf(address))
  } catch {
    // blocked: nothing to take away
  }
}

/** The stored draft of a terminal, or null. One that is not for this terminal, or is broken or old, is taken out of storage. */
export function readDraft(storage: Store | null, owner: Owner, env: Env, now: number): Loaded | null {
  if (!storage) return null
  let text: string | null
  try {
    text = storage.getItem(keyOf(owner.address))
  } catch {
    return null
  }
  if (text === null) return null
  let found: Restored | null
  try {
    found = decode(JSON.parse(text), owner.created, now, env)
  } catch {
    found = null
  }
  if (!found) {
    removeDraft(storage, owner.address)
    return null
  }
  return { ...found, stored: text }
}

/**
 * Write a draft, or take its copy out when it has nothing in it. When storage will not take it (full, or blocked) the copy
 * from before is taken out too: a reload must not bring back text that has since been changed or deleted. What is stored
 * afterwards: the text written, or null when there is nothing.
 */
export function writeDraft(storage: Store | null, owner: Owner, draft: Draft, now: number): string | null {
  if (!storage) return null
  const stored = encode(owner, draft, now)
  try {
    if (stored === null) {
      storage.removeItem(keyOf(owner.address))
      return null
    }
    const text = JSON.stringify(stored)
    storage.setItem(keyOf(owner.address), text)
    return text
  } catch {
    removeDraft(storage, owner.address)
    return null
  }
}

/** The keys of every stored draft. */
function draftKeys(storage: Store): string[] {
  const keys: string[] = []
  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (key !== null && key.startsWith(DRAFT_PREFIX)) keys.push(key)
    }
  } catch {
    // blocked
  }
  return keys
}

/** Take out every draft not saved for 7 days, and every one that is broken or of another version. How many went. */
export function sweepDrafts(storage: Store | null, now: number): number {
  if (!storage) return 0
  let gone = 0
  for (const key of draftKeys(storage)) {
    let keep = false
    try {
      const raw: unknown = JSON.parse(storage.getItem(key) ?? "")
      keep = isObject(raw) && raw.v === DRAFT_VERSION && typeof raw.savedAt === "number" && Number.isFinite(raw.savedAt) && now - raw.savedAt <= DRAFT_LIFETIME_MS
    } catch {
      keep = false
    }
    if (keep) continue
    try {
      storage.removeItem(key)
      gone++
    } catch {
      // blocked
    }
  }
  return gone
}

/** Take out every stored draft (tests start from nothing). */
export function wipeDrafts(storage: Store | null): void {
  if (!storage) return
  for (const key of draftKeys(storage)) {
    try {
      storage.removeItem(key)
    } catch {
      // blocked
    }
  }
}

/**
 * When drafts are written. A change is written once typing has stopped for `SAVE_AFTER_MS`, and what is waiting is written
 * when the page goes (`pagehide`). A key can be held, while its send waits for the answer: nothing is written for it, and its
 * copy is taken out, since the message has most likely gone and a draft that comes back invites a second send.
 *
 * Another tab of the browser may have a draft for the same terminal, in the same place. What this tab takes out, when its
 * send starts or ends, is only the copy it wrote or read itself; one another tab has saved since stays (the last to save wins).
 */
export class Saver {
  private waiting = new Map<string, { owner: Owner; draft: Draft; timer: ReturnType<typeof setTimeout>; late: boolean }>()
  private held = new Set<string>()
  /** By terminal address, the text this page last wrote or read there (null: it has left nothing). */
  private mine = new Map<string, string | null>()
  private listening = false

  constructor(
    private storage: () => Store | null = browserStorage,
    private now: () => number = Date.now,
    private after: number = SAVE_AFTER_MS,
  ) {}

  /** The draft changed: it is written when typing has stopped for a moment. */
  schedule(key: string, owner: Owner, draft: Draft, late = false): void {
    if (this.held.has(key)) return
    this.listen()
    const before = this.waiting.get(key)
    if (before) clearTimeout(before.timer)
    const timer = setTimeout(() => this.write(key), this.after)
    this.waiting.set(key, { owner, draft, timer, late })
  }

  /** Everything that is waiting is written now, except a draft a failed send gave back (see `release`). */
  flush(): void {
    for (const key of [...this.waiting.keys()]) if (!this.waiting.get(key)!.late) this.write(key)
  }

  /** A send starts: its copy is taken out and nothing is written until `release` or `clear`. */
  hold(key: string, owner: Owner): void {
    this.cancel(key)
    this.held.add(key)
    this.takeOut(owner)
  }

  /** The page read this text from storage for the terminal (null: there was nothing): that copy is its own to take out. */
  adopt(owner: Owner, stored: string | null): void {
    this.mine.set(owner.address, stored)
  }

  /**
   * The send failed: the draft is as it was, and is written again after the usual moment, but not by a page that goes before it: when
   * the browser cuts a send off as the page goes, that failure arrives just before the page is gone, the backend may have taken the
   * message, and a reload must not bring its text back to be sent twice. Typing in the box again makes it an ordinary draft.
   */
  release(key: string, owner: Owner, draft: Draft): void {
    this.held.delete(key)
    this.schedule(key, owner, draft, true)
  }

  /** The draft is gone for good: no copy is left, and none is waiting. */
  clear(key: string, owner: Owner): void {
    this.cancel(key)
    this.held.delete(key)
    this.takeOut(owner)
  }

  /** Forget everything that is waiting or held, and write nothing (tests start from nothing). */
  reset(): void {
    for (const key of [...this.waiting.keys()]) this.cancel(key)
    this.held.clear()
    this.mine.clear()
  }

  /** Takes the stored copy out, if it is the one this page wrote or read: one saved by another tab since stays. */
  private takeOut(owner: Owner): void {
    const storage = this.storage()
    if (!storage) return
    try {
      if (storage.getItem(keyOf(owner.address)) !== (this.mine.get(owner.address) ?? null)) return
    } catch {
      return
    }
    removeDraft(storage, owner.address)
    this.mine.set(owner.address, null)
  }

  private cancel(key: string): void {
    const waiting = this.waiting.get(key)
    if (waiting) clearTimeout(waiting.timer)
    this.waiting.delete(key)
  }

  private write(key: string): void {
    const waiting = this.waiting.get(key)
    if (!waiting) return
    this.cancel(key)
    this.mine.set(waiting.owner.address, writeDraft(this.storage(), waiting.owner, waiting.draft, this.now()))
  }

  private listen(): void {
    if (this.listening || typeof window === "undefined") return
    this.listening = true
    window.addEventListener("pagehide", () => this.flush())
  }
}
