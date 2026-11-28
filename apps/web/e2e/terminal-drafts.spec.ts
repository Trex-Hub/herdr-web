import fs from "node:fs"
import path from "node:path"
import { expect, test, type Page } from "@playwright/test"
import { scratchEnv } from "../../../scripts/scratch-env.mjs"
import { PASSPHRASE, restartBackend } from "./global-setup"
import { file, pastePicture, png } from "./images"
import { addSpace, hc, liveDir, root } from "./scratch"
import { StandIn, type Action } from "./stand-in"

// A draft survives a reload (DEV-46), against the real backend, a scratch core and a stand-in for pi-live that records every `send`:
// text, a long paste and a picture come back after a reload (the thumbnail from the backend, the paste whole) and go to pi whole;
// once sent they do not come back; no empty box is painted on the way; a picture still uploading when the page went is said so; a
// send that waits when the page is reloaded leaves an empty box and one message; a picture that expired while the draft waited says
// so and Send says why; drafts that must not load (another terminal, too old, malformed); storage that is full. No pi and no model.
// (Named so that it runs after shell.spec.ts, which expects the core's herdr-app doc at version 0: this spec adds a space.)

const osc = (state: string) => `printf '\\033]7501;state=${state}:app=pi\\007'`
const SHOTS = "/tmp/hw-shots"
const TINY_LIFETIME_HOURS = 0.001 // 3.6 seconds
const DAY = 24 * 60 * 60 * 1000
const payload = Array.from({ length: 11 }, (_, i) => `a line of the log, ${i + 1}`).join("\n")

test.use({ permissions: ["clipboard-read", "clipboard-write"] })
test.describe.configure({ mode: "serial" })

const started: string[] = []
let agent: StandIn
let address = ""
let sessions = ""

test.beforeAll(async () => {
  const folder = fs.mkdtempSync(path.join(root(), "drafts-"))
  sessions = path.join(folder, "sessions")
  await addSpace({ id: "sp-drafts", name: "draftspace", folder })
  await fs.promises.mkdir(SHOTS, { recursive: true })
  address = (JSON.parse(hc("run", "--bg", "--name", "drafts-agent", "--keep", "--no-parent", "--label", "herdr.space=sp-drafts", "--label", "herdr.seen=0", "--", "sh", "-c", `${osc("idle")}; sleep 600`)) as { address: string }).address
  started.push(address)
  agent = await StandIn.connect({ liveDir: liveDir(), terminalId: address, dir: sessions, stepMs: 60 })
})
test.afterAll(() => {
  agent?.close()
  for (const a of started) {
    try {
      hc("kill", a)
    } catch {
      // already ended
    }
  }
})

const imageDir = () => fs.realpathSync(scratchEnv(root()).HERDR_WEB_IMAGE_DIR!)
const stored = () => fs.readdirSync(imageDir()).sort()
const newFiles = (before: string[]) => stored().filter((n) => !before.includes(n)).map((n) => path.join(imageDir(), n))
/** Every message the stand-in was asked to send, in order. */
const sent = () => agent.actions.flatMap((a) => (a.op === "send" ? [a.text] : []))
const input = (page: Page) => page.getByTestId("composer-input")
const chips = (page: Page) => page.getByTestId("image-chip")
const pasteChips = (page: Page) => page.getByTestId("paste-chip")
const KEY = () => `herdr-web.draft.${address}`

type Stored = { v: number; created_ms: number; text: string; pastes: { n: number; text: string }[]; images: { n: number; id: string | null; name: string }[]; savedAt: number }
/** What the browser has stored for this terminal's draft (null: nothing). */
const storedDraft = (page: Page): Promise<Stored | null> =>
  page.evaluate((k) => {
    const raw = localStorage.getItem(k)
    return raw === null ? null : JSON.parse(raw)
  }, KEY())
const keys = (page: Page): Promise<string[]> => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("herdr-web.draft.")))
/** Waits until what is stored satisfies `ok` (the page saves 300 ms after typing stops). */
const savedWhen = (page: Page, ok: (d: Stored | null) => boolean) => expect.poll(async () => ok(await storedDraft(page)), { timeout: 8000 }).toBe(true)
const gone = (page: Page) => savedWhen(page, (d) => d === null)

/** Sees what is painted: on every frame, the text in the composer's box once there is one (so an empty box that is shown for a moment shows up). */
async function record(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __frames: string[] }
    w.__frames = []
    const look = () => {
      const box = document.querySelector<HTMLTextAreaElement>("[data-testid=composer-input]")
      if (box) w.__frames.push(box.value)
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
}
const frames = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as { __frames: string[] }).__frames)

async function toChat(page: Page, opts: { theme?: "light" | "dark"; phone?: boolean } = {}) {
  await page.addInitScript((t) => localStorage.setItem("herdr-web.theme", t), opts.theme ?? "dark")
  if (!opts.phone) await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/login")
  await page.getByLabel("Passphrase").fill(PASSPHRASE)
  await page.getByRole("button", { name: "Sign in" }).click()
  await page.getByTestId("space-row").filter({ hasText: "draftspace" }).click()
  // The shell is not laid out for a phone yet; the sidebar steps aside so that the chat has the width.
  if (opts.phone) await page.getByRole("button", { name: "Collapse sidebar" }).tap()
  await openChat(page)
}
async function openChat(page: Page) {
  await expect(page.getByTestId("view-toggle")).toBeVisible({ timeout: 15_000 })
  await page.getByTestId("view-chat").click()
  await expect(page.getByTestId("composer")).toBeVisible({ timeout: 10_000 })
  await expect(input(page)).toBeEnabled()
}
/** The page loaded again, the chat open again. */
async function reopen(page: Page) {
  await page.reload()
  await openChat(page)
}

async function pasteText(page: Page, text: string) {
  await page.evaluate((value) => navigator.clipboard.writeText(value), text)
  await page.keyboard.press("ControlOrMeta+V")
}
async function pick(page: Page, paths: string[], tap = false) {
  const chooser = page.waitForEvent("filechooser")
  if (tap) await page.getByTestId("attach").tap()
  else await page.getByTestId("attach").click()
  await (await chooser).setFiles(paths)
}
const ready = async (page: Page, n: number) => {
  await expect(chips(page)).toHaveCount(n)
  for (let i = 0; i < n; i++) await expect(chips(page).nth(i)).toHaveAttribute("data-state", "ready", { timeout: 15_000 })
}
/** The message went: the box is empty again and the turn it started has played out, so the next send is one of its own. */
async function settled(page: Page) {
  await expect(input(page)).toHaveValue("")
  await agent.idle()
  await expect(page.getByTestId("stop")).toHaveCount(0, { timeout: 15_000 })
}
const thumbnailLoaded = (page: Page, n = 0) => expect.poll(() => chips(page).nth(n).getByTestId("image-chip-thumb").evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 10_000 }).toBeGreaterThan(0)
const loaded = (page: Page, width: number) => expect.poll(() => page.getByTestId("image-viewer-image").evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 10_000 }).toBe(width)
const opened = (page: Page) => expect.poll(() => page.getByTestId("image-viewer").evaluate((el) => el.getAnimations({ subtree: true }).length), { timeout: 3000 }).toBe(0)

/** Holds the stand-in's answer to the next `send` (the same way zz-composer-attack does), so the page can be reloaded while it waits. */
function holdSends() {
  const raw = agent as unknown as { act: (a: Action) => void; result: (id: Action["reqId"]) => void }
  const act = raw.act.bind(agent)
  let held: Action | undefined
  raw.act = (action: Action) => {
    if (action.op !== "send") return act(action)
    held = action
    agent.actions.push(action)
  }
  return {
    arrived: () => held !== undefined,
    release: () => {
      if (!held) throw new Error("no send held")
      raw.result(held.reqId)
      held = undefined
    },
    restore: () => {
      raw.act = act
    },
  }
}

test("text, a long paste and a picture come back after a reload, the thumbnail from the backend, and go to pi whole; once sent they do not come back, and no empty box is painted on the way", async ({ page }) => {
  const before = stored()
  const sentBefore = sent().length
  const responses: { url: string; status: number }[] = []
  page.on("response", (r) => r.url().includes("/api/images/") && responses.push({ url: r.url(), status: r.status() }))
  await record(page)
  await toChat(page, { theme: "light" })

  await input(page).click()
  await page.keyboard.type("Look at ")
  await pasteText(page, payload)
  await expect(pasteChips(page)).toHaveCount(1)
  await page.keyboard.type(" and ")
  await pastePicture(page, png(300, 200))
  await page.keyboard.type("and tell me why")
  await ready(page, 1)
  const text = "Look at [Pasted text #1 · 11 lines] and [Image #1] and tell me why"
  await expect(input(page)).toHaveValue(text)
  const [picture] = newFiles(before)
  expect(picture).toBeTruthy()
  await savedWhen(page, (d) => d?.text === text && d.pastes.length === 1 && d.images.length === 1 && d.images[0]!.id === path.basename(picture!))
  expect(await keys(page)).toEqual([KEY()]) // one key per terminal

  await reopen(page)
  await expect(input(page)).toHaveValue(text)
  await expect(pasteChips(page)).toHaveCount(1)
  await ready(page, 1)
  await thumbnailLoaded(page)
  expect(responses.filter((r) => r.url.endsWith(path.basename(picture!))).map((r) => r.status)).toContain(200)
  // Not one frame of the reloaded page showed the box empty, or anything but what was stored.
  const seen = await frames(page)
  expect(seen.length).toBeGreaterThan(0)
  expect([...new Set(seen)]).toEqual([text])
  await page.screenshot({ path: `${SHOTS}/dev46-restored-light-1440.png` })

  // The restored picture opens in the viewer, fetched with the cookie.
  await page.getByTestId("image-chip-open").click()
  await loaded(page, 300)
  await opened(page)
  await page.keyboard.press("Escape")
  await expect(page.getByTestId("image-viewer")).toHaveCount(0)

  // The box takes input where it was: the draft is the person's again, and goes whole.
  await input(page).click()
  await page.keyboard.press("End")
  await page.keyboard.type("?")
  await page.keyboard.press("Enter")
  await expect.poll(() => sent().slice(sentBefore), { timeout: 10_000 }).toEqual([`Look at ${payload} and [Image #1: ${picture}] and tell me why?`])
  await settled(page)
  await gone(page)
  await reopen(page)
  await expect(input(page)).toHaveValue("")
  await expect(pasteChips(page)).toHaveCount(0)
  await expect(chips(page)).toHaveCount(0)
  expect(await keys(page)).toEqual([])
})

test.describe("on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test("a draft with a picture and a paste comes back after a reload", async ({ page }) => {
    const before = stored()
    await record(page)
    await toChat(page, { theme: "dark", phone: true })
    await input(page).tap()
    await page.keyboard.type("on my phone ")
    await pasteText(page, payload)
    await pick(page, [file("phone.png", png(240, 160, [200, 90, 40]))], true)
    await ready(page, 1)
    const picture = newFiles(before)[0]!
    await savedWhen(page, (d) => d?.pastes.length === 1 && d.images[0]?.id === path.basename(picture))
    const text = await input(page).inputValue()
    expect(text).toContain("[Pasted text #1 · 11 lines]")
    expect(text).toContain("[Image #1]")

    await reopen(page)
    await expect(input(page)).toHaveValue(text)
    await expect(pasteChips(page)).toHaveCount(1)
    await ready(page, 1)
    await thumbnailLoaded(page)
    expect([...new Set(await frames(page))]).toEqual([text])
    await page.screenshot({ path: `${SHOTS}/dev46-restored-dark-390.png` })
    // Leave nothing behind for the next spec.
    await page.getByRole("button", { name: "Remove Image #1" }).tap()
    await page.getByRole("button", { name: /^Remove Pasted text/ }).tap()
    await input(page).fill("")
    await gone(page)
  })
})

test("a picture that had not finished uploading when the page went comes back as a sentence, and its marker is gone", async ({ page }) => {
  await toChat(page, { theme: "dark" })
  await page.route("**/api/images", () => {}) // the upload never ends
  await input(page).click()
  await page.keyboard.type("look at this ")
  await pick(page, [file("slow.png", png(200, 120))])
  await expect(chips(page)).toHaveAttribute("data-state", "uploading")
  await savedWhen(page, (d) => d?.images.length === 1 && d.images[0]!.id === null)
  expect((await storedDraft(page))!.images[0]).toMatchObject({ n: 1, id: null, name: "slow.png" })

  await reopen(page) // the upload is still held when the page goes
  await expect(page.getByTestId("composer-error")).toHaveText("Image #1 didn't finish uploading. Attach it again.")
  await expect(input(page)).toHaveValue("look at this")
  await expect(chips(page)).toHaveCount(0)
  await page.screenshot({ path: `${SHOTS}/dev46-unfinished-dark-1440.png` })
  // And it is said once: the stored copy was rewritten without it.
  await savedWhen(page, (d) => d?.text === "look at this" && d.images.length === 0)
  await reopen(page)
  await expect(page.getByTestId("composer-error")).toHaveCount(0)
  await expect(input(page)).toHaveValue("look at this")
  await input(page).fill("")
  await gone(page)
})

test("a page reloaded while a send waits shows an empty box, and the message goes once", async ({ page }) => {
  const sentBefore = sent().length
  const hold = holdSends()
  try {
    await toChat(page, { theme: "dark" })
    await input(page).click()
    await page.keyboard.type("going out")
    await savedWhen(page, (d) => d?.text === "going out")
    await page.keyboard.press("Enter")
    await expect.poll(() => hold.arrived(), { timeout: 10_000 }).toBe(true)
    await expect(input(page)).toHaveAttribute("readonly", "") // nothing can be added while it waits
    await gone(page) // the stored copy went with the send

    await reopen(page)
    await expect(input(page)).toHaveValue("") // the page did not bring the sent text back
    hold.release()
    await expect.poll(() => sent().slice(sentBefore), { timeout: 10_000 }).toEqual(["going out"])
    await agent.idle()
    await expect(page.getByTestId("stop")).toHaveCount(0, { timeout: 15_000 })
    await expect(input(page)).toHaveValue("")
    expect(await storedDraft(page)).toBeNull()
    await reopen(page)
    await expect(input(page)).toHaveValue("")
    expect(sent().slice(sentBefore)).toEqual(["going out"]) // once
  } finally {
    hold.restore()
  }
})

test("a picture that expired while the draft waited says so after the reload, Send says why and the draft is kept; taking it out lets the message go", async ({ page }) => {
  const before = stored()
  const sentBefore = sent().length
  await toChat(page, { theme: "dark" })
  await input(page).click()
  await page.keyboard.type("what do you see in ")
  await pick(page, [file("old.png", png(260, 160, [90, 60, 160]))])
  await ready(page, 1)
  const files = newFiles(before)
  expect(files).toHaveLength(1)
  await savedWhen(page, (d) => d?.images[0]?.id === path.basename(files[0]!))
  const text = "what do you see in [Image #1] "

  // Let it grow older than the tiny lifetime the backend is about to start with: it sweeps at start.
  await expect.poll(() => Date.now() - fs.statSync(files[0]!).mtimeMs, { timeout: 15_000 }).toBeGreaterThan(TINY_LIFETIME_HOURS * 3_600_000 + 500)
  try {
    await restartBackend(root(), { HERDR_WEB_IMAGE_TTL_HOURS: String(TINY_LIFETIME_HOURS) })
    expect(fs.existsSync(files[0]!)).toBe(false) // gone from the disk
    await reopen(page)
    await expect(input(page)).toHaveValue(text)
    await expect(chips(page)).toHaveCount(1)
    await expect(chips(page)).toHaveAttribute("data-state", "expired", { timeout: 10_000 })
    await expect(chips(page)).toContainText("Image #1 · expired")
    await page.screenshot({ path: `${SHOTS}/dev46-expired-dark-1440.png` })
    await page.getByTestId("image-chip-open").click()
    await expect(page.getByTestId("image-viewer-gone")).toHaveText("This image has expired.")
    await opened(page)
    await page.keyboard.press("Escape")

    await page.getByTestId("send").click()
    await expect(page.getByTestId("composer-error")).toHaveText("Image #1 has expired. Remove it and attach it again.")
    await expect(input(page)).toHaveValue(text) // the draft is as it was
    expect(sent().slice(sentBefore)).toEqual([])
    await page.screenshot({ path: `${SHOTS}/dev46-expired-refused-dark-1440.png` })
    // The refusal did not lose it: another reload still has it.
    await savedWhen(page, (d) => d?.text === text && d.images.length === 1)
    await reopen(page)
    await expect(input(page)).toHaveValue(text)
    await expect(chips(page)).toHaveAttribute("data-state", "expired", { timeout: 10_000 })

    await page.getByRole("button", { name: "Remove Image #1" }).click()
    await page.getByTestId("send").click()
    await expect.poll(() => sent().slice(sentBefore), { timeout: 10_000 }).toEqual(["what do you see in"])
    await settled(page)
    await gone(page)
  } finally {
    await restartBackend(root()) // the lifetime every other spec expects
  }
})

test("a stored draft that is not this terminal's, or too old, or broken does not come back; one a few days old does", async ({ page }) => {
  await toChat(page, { theme: "dark" })
  await input(page).click()
  await page.keyboard.type("kept for days")
  await savedWhen(page, (d) => d?.text === "kept for days")
  const real = (await storedDraft(page))!
  expect(real).toMatchObject({ v: 1, text: "kept for days", pastes: [], images: [] })
  expect(real.savedAt).toBeGreaterThan(Date.now() - 60_000)

  /** Puts `value` in storage as the draft, loads the page again; the box says what it shows, and whether the key is still there. */
  async function load(value: unknown) {
    await page.evaluate(([k, v]) => localStorage.setItem(k as string, v as string), [KEY(), typeof value === "string" ? value : JSON.stringify(value)])
    await reopen(page)
  }

  await load({ ...real, savedAt: Date.now() - 6 * DAY })
  await expect(input(page)).toHaveValue("kept for days")
  expect(await storedDraft(page)).not.toBeNull()

  await load({ ...real, savedAt: Date.now() - 8 * DAY })
  await expect(input(page)).toHaveValue("")
  await gone(page)

  await load({ ...real, created_ms: real.created_ms + 1 }) // a terminal that took the address of an earlier one
  await expect(input(page)).toHaveValue("")
  await gone(page)

  await load("{not json")
  await expect(input(page)).toHaveValue("")
  await gone(page)

  await load({ ...real, v: 2 })
  await expect(input(page)).toHaveValue("")
  await gone(page)

  // Another terminal's draft is not touched by this one's, nor shown in it.
  await page.evaluate(() => localStorage.setItem("herdr-web.draft.t999999", JSON.stringify({ v: 1, created_ms: 1, text: "somewhere else", pastes: [], images: [], next: 1, nextImage: 1, savedAt: Date.now() })))
  await reopen(page)
  await expect(input(page)).toHaveValue("")
  expect(await keys(page)).toEqual(["herdr-web.draft.t999999"])
  await page.evaluate(() => localStorage.removeItem("herdr-web.draft.t999999"))
})

test("when the browser cannot store it, the draft stays in the page: no error, and the message goes", async ({ page }) => {
  const sentBefore = sent().length
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key.startsWith("herdr-web.draft.")) throw new DOMException("full", "QuotaExceededError")
      return set.call(this, key, value)
    }
  })
  await toChat(page, { theme: "dark" })
  await input(page).click()
  await page.keyboard.type("nowhere to keep this")
  await page.waitForTimeout(700) // longer than the page waits before it saves
  await expect(page.getByTestId("composer-error")).toHaveCount(0)
  expect(await keys(page)).toEqual([])
  await expect(input(page)).toHaveValue("nowhere to keep this")
  await page.keyboard.press("Enter")
  await expect.poll(() => sent().slice(sentBefore), { timeout: 10_000 }).toEqual(["nowhere to keep this"])
  await settled(page)
  await expect(page.getByTestId("composer-error")).toHaveCount(0)
})
