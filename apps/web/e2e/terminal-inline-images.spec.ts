import fs from "node:fs"
import path from "node:path"
import { expect, request, test, type Page } from "@playwright/test"
import { scratchEnv } from "../../../scripts/scratch-env.mjs"
import { BACKEND_PORT } from "../playwright.config"
import { PASSPHRASE, restartBackend } from "./global-setup"
import { file, noise, pastePicture, png, pngSize } from "./images"
import { addSpace, hc, liveDir, root } from "./scratch"
import { StandIn, type Action, type ContentBlock } from "./stand-in"

// Images that go inside the message (DEV-47), against the real backend, a scratch core and stand-ins for pi-live that record every
// `send` exactly as given: a pasted and a picked picture reach a pi-live 0.3 as `content` (the text, then the images, as the stored
// files are, nothing else); two markers swapped by cut and paste come out renumbered with their pictures in that order; the bubble's
// chips and the viewer show the pictures through the session file, also after a reload and after the lifetime of the files in the
// backend's folder; a model that takes text only gets the paths and the box says so first; an older pi-live gets the paths and the
// box says nothing; a message too big for pi-live's line goes by paths and the next one goes inline again. No pi and no model.
// (Named so that it runs after shell.spec.ts, which expects the core's herdr-app doc at version 0: this spec adds two spaces.)

const osc = (state: string) => `printf '\\033]7501;state=${state}:app=pi\\007'`
const SHOTS = "/tmp/hw-shots"
const TINY_LIFETIME_HOURS = 0.001 // 3.6 seconds
const warningFor = (model: string) => `${model} can't see images. They'll be sent as file paths, and the agent may not be able to open them.`

test.use({ permissions: ["clipboard-read", "clipboard-write"] })
test.describe.configure({ mode: "serial" })

const started: string[] = []
const sessionsOf = (folder: string) => path.join(folder, "sessions")
let agent: StandIn // a pi-live 0.3, whose model (Alpha) reads images
let older: StandIn // a pi-live 0.2

async function terminalIn(space: string, name: string, folder: string, features?: string[]): Promise<StandIn> {
  const address = (JSON.parse(hc("run", "--bg", "--name", name, "--keep", "--no-parent", "--label", `herdr.space=${space}`, "--label", "herdr.seen=0", "--", "sh", "-c", `${osc("idle")}; sleep 600`)) as { address: string }).address
  started.push(address)
  return StandIn.connect({ liveDir: liveDir(), terminalId: address, dir: sessionsOf(folder), stepMs: 60, ...(features && { features }) })
}

test.beforeAll(async () => {
  const inline = fs.mkdtempSync(path.join(root(), "inline-"))
  const old = fs.mkdtempSync(path.join(root(), "oldpi-"))
  await addSpace({ id: "sp-inline", name: "inlinespace", folder: inline })
  await addSpace({ id: "sp-oldpi", name: "oldpispace", folder: old })
  await fs.promises.mkdir(SHOTS, { recursive: true })
  agent = await terminalIn("sp-inline", "inline-agent", inline, ["chat", "control", "images"])
  older = await terminalIn("sp-oldpi", "old-agent", old)
})
test.afterAll(() => {
  agent?.close()
  older?.close()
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
const sends = (who: StandIn = agent) => who.actions.filter((a): a is Extract<Action, { op: "send" }> => a.op === "send")
const input = (page: Page) => page.getByTestId("composer-input")
const chips = (page: Page) => page.getByTestId("image-chip")
const userRows = (page: Page) => page.getByTestId("row-user")
const warning = (page: Page) => page.getByTestId("composer-model-warning")
const b64 = (name: string) => fs.readFileSync(name).toString("base64")
const image = (name: string): ContentBlock => ({ type: "image", data: b64(name), mimeType: "image/png" })
const widthOf = (name: string) => pngSize(fs.readFileSync(name)).width

async function toChat(page: Page, space: string, opts: { theme?: "light" | "dark"; phone?: boolean } = {}) {
  await page.addInitScript((t) => localStorage.setItem("herdr-web.theme", t), opts.theme ?? "dark")
  if (!opts.phone) await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/login")
  await page.getByLabel("Passphrase").fill(PASSPHRASE)
  await page.getByRole("button", { name: "Sign in" }).click()
  await page.getByTestId("space-row").filter({ hasText: space }).click()
  if (opts.phone) await page.getByRole("button", { name: "Collapse sidebar" }).tap()
  await expect(page.getByTestId("view-toggle")).toBeVisible({ timeout: 10_000 })
  await page.getByTestId("view-chat").click()
  await expect(page.getByTestId("composer")).toBeVisible({ timeout: 10_000 })
  await expect(input(page)).toBeEnabled()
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

/** The message went: the box is empty and the turn it started has played out, so the next send is one of its own. */
async function settled(page: Page, who: StandIn = agent) {
  await expect(input(page)).toHaveValue("")
  await who.idle()
  await expect(page.getByTestId("stop")).toHaveCount(0, { timeout: 15_000 })
}

const loaded = (page: Page, width: number) => expect.poll(() => page.getByTestId("image-viewer-image").evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 10_000 }).toBe(width)
const opened = (page: Page) => expect.poll(() => page.getByTestId("image-viewer").evaluate((el) => el.getAnimations({ subtree: true }).length), { timeout: 3000 }).toBe(0)

async function chooseModel(page: Page, name: string) {
  await page.getByTestId("model-select").click()
  await page.getByRole("option", { name }).click()
  await expect(page.getByTestId("model-select")).toContainText(name)
  await expect(page.getByRole("option")).toHaveCount(0) // the list has gone, so a screenshot taken now is of the page
}

async function reloadToChat(page: Page) {
  await page.reload()
  await expect(page.getByTestId("view-toggle")).toBeVisible({ timeout: 15_000 })
  await page.getByTestId("view-chat").click()
  await expect(page.getByTestId("composer")).toBeVisible({ timeout: 10_000 })
}

test("a pasted screenshot and a picked picture go to pi inside the message, as the stored files are; the bubble's chips open them from the session, also after a reload", async ({ page }) => {
  const before = stored()
  const sentBefore = sends().length
  const responses: { url: string; status: number; type: string | undefined }[] = []
  page.on("response", (r) => r.url().includes("/rows/") && responses.push({ url: r.url(), status: r.status(), type: r.headers()["content-type"] }))
  const picked = png(480, 320, [40, 120, 200])
  await toChat(page, "inlinespace", { theme: "light" })

  await input(page).click()
  await page.keyboard.type("What is wrong in ")
  await pastePicture(page, png(300, 200))
  await expect(chips(page)).toHaveCount(1)
  await page.keyboard.type("compared with ")
  await pick(page, [file("inline-second.png", picked)])
  await ready(page, 2)
  await input(page).click()
  await page.keyboard.press("End")
  await page.keyboard.type("?")
  await expect(input(page)).toHaveValue("What is wrong in [Image #1] compared with [Image #2] ?")
  await expect(warning(page)).toHaveCount(0) // Alpha reads images
  await page.screenshot({ path: `${SHOTS}/dev47-composer-light-1440.png` })

  const files = newFiles(before)
  const first = files.find((f) => widthOf(f) === 300)!
  const second = files.find((f) => widthOf(f) === 480)!
  expect(first).toBeTruthy()
  expect(fs.readFileSync(second)).toEqual(picked)

  await page.keyboard.press("Enter")
  await expect.poll(() => sends().length, { timeout: 10_000 }).toBe(sentBefore + 1)
  // Exactly what pi-live was asked: no `text`, one text block, then one block for each picture, the stored file's bytes.
  const asked = sends()[sentBefore]!
  expect(Object.keys(asked).sort()).toEqual(["content", "op", "reqId", "type"])
  expect(asked.content).toEqual([{ type: "text", text: "What is wrong in [Image #1] compared with [Image #2] ?" }, image(first), image(second)])
  await settled(page)
  await expect(chips(page)).toHaveCount(0)

  // In the thread: the two markers are chips, in place, from the session file.
  const row = userRows(page).last()
  await expect(row.getByTestId("image-mark")).toHaveText(["Image #1", "Image #2"])
  await expect(row.locator("[data-slot=bubble-content]")).toHaveText("What is wrong in Image #1 compared with Image #2 ?")
  await expect(row.getByTestId("image-mark").first()).toHaveAttribute("data-state", "ready")
  await expect(row.getByText(/images? attached/)).toHaveCount(0) // every picture has its chip, so nothing counts them again
  await page.screenshot({ path: `${SHOTS}/dev47-bubble-light-1440.png` })

  await row.getByTestId("image-mark").nth(1).click()
  await expect(page.getByTestId("image-viewer-title")).toHaveText("Image #2")
  await loaded(page, 480)
  await opened(page)
  await page.screenshot({ path: `${SHOTS}/dev47-viewer-light-1440.png` })
  await page.keyboard.press("Escape")
  await expect(page.getByTestId("image-viewer")).toHaveCount(0)
  const served = responses.filter((r) => /\/api\/chat\/t[0-9a-z]+\/rows\/[^/]+\/images\/1$/.test(r.url))
  expect(served.map((r) => [r.status, r.type])).toContainEqual([200, "image/png"])
  // Asked from the session file, not from the image folder.
  expect(responses.every((r) => !r.url.includes("/api/images/"))).toBe(true)

  // A request that carries no cookie is not answered.
  const stranger = await request.newContext()
  try {
    expect((await stranger.get(served[0]!.url)).status()).toBe(401)
  } finally {
    await stranger.dispose()
  }

  // After a reload the chips are there and open.
  await reloadToChat(page)
  const again = userRows(page).last().getByTestId("image-mark")
  await expect(again).toHaveText(["Image #1", "Image #2"])
  await again.first().click()
  await loaded(page, 300)
})

test("two markers swapped by cut and paste are renumbered: the agent gets [Image #1] and [Image #2] with the pictures in that order, and so does the thread", async ({ page }) => {
  const before = stored()
  const sentBefore = sends().length
  await toChat(page, "inlinespace", { theme: "dark" })

  await input(page).click()
  await page.keyboard.type("left ")
  await pastePicture(page, png(200, 140, [200, 60, 60]))
  await expect(chips(page)).toHaveCount(1)
  await page.keyboard.type("right ")
  await pastePicture(page, png(340, 140, [60, 60, 200]))
  await ready(page, 2)
  await expect(input(page)).toHaveValue("left [Image #1] right [Image #2] ")

  // Cut the second marker and put it first, as a person moves a word.
  await input(page).evaluate((el: HTMLTextAreaElement) => {
    el.focus()
    const at = el.value.indexOf("[Image #2]")
    el.setSelectionRange(at, at + "[Image #2]".length)
  })
  await page.keyboard.press("ControlOrMeta+X")
  await expect(input(page)).toHaveValue("left [Image #1] right  ")
  await input(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 0)) // the keys that go to the start differ by system
  await page.keyboard.press("ControlOrMeta+V")
  await expect(input(page)).toHaveValue("[Image #2]left [Image #1] right  ")
  await expect(chips(page)).toHaveCount(2) // both pictures are still in the draft
  await page.screenshot({ path: `${SHOTS}/dev47-swapped-dark-1440.png` })

  await page.keyboard.press("Enter")
  await expect.poll(() => sends().length, { timeout: 10_000 }).toBe(sentBefore + 1)
  const [red, blue] = (() => {
    const files = newFiles(before)
    return [files.find((f) => widthOf(f) === 200)!, files.find((f) => widthOf(f) === 340)!]
  })()
  // The agent is told the blue one (340) is #1 and the red one (200) is #2, the pictures in that order.
  expect(sends()[sentBefore]!.content).toEqual([{ type: "text", text: "[Image #1]left [Image #2] right" }, image(blue), image(red)])
  await settled(page)

  const marks = userRows(page).last().getByTestId("image-mark")
  await expect(marks).toHaveText(["Image #1", "Image #2"])
  await page.screenshot({ path: `${SHOTS}/dev47-swapped-bubble-dark-1440.png` })
  await marks.nth(0).click()
  await loaded(page, 340)
  await page.keyboard.press("Escape")
  await marks.nth(1).click()
  await loaded(page, 200)
  await page.keyboard.press("Escape")
})

test("a model that takes text only: the box says so above the input, the message goes by paths all the same, and a model that sees them brings inline back", async ({ page }) => {
  const before = stored()
  const sentBefore = sends().length
  await toChat(page, "inlinespace", { theme: "light" })
  await expect(page.getByTestId("model-select")).toContainText("Alpha")

  await pick(page, [file("inline-text-only.png", png(260, 180, [90, 160, 60]))])
  await ready(page, 1)
  await expect(warning(page)).toHaveCount(0)

  await chooseModel(page, "Beta")
  await expect(warning(page)).toHaveText(warningFor("Beta"))
  await expect(page.getByTestId("send")).toBeEnabled()
  // It sits on one line above the input.
  const [w, box] = [await warning(page).boundingBox(), await page.getByTestId("composer-input").boundingBox()]
  expect(w!.y + w!.height).toBeLessThanOrEqual(box!.y)
  await page.screenshot({ path: `${SHOTS}/dev47-warning-light-1440.png` })

  await chooseModel(page, "Alpha")
  await expect(warning(page)).toHaveCount(0)
  await chooseModel(page, "Beta")
  await expect(warning(page)).toHaveText(warningFor("Beta"))

  await input(page).click()
  await page.keyboard.press("End")
  await page.keyboard.type("what is this")
  await page.getByTestId("send").click()
  const [path1] = newFiles(before)
  await expect.poll(() => sends().length, { timeout: 10_000 }).toBe(sentBefore + 1)
  const asked = sends()[sentBefore]!
  expect(asked.content).toBeUndefined()
  expect(asked.text).toBe(`[Image #1] what is this`.replace("[Image #1]", `[Image #1: ${path1}]`))
  await settled(page)
  await expect(warning(page)).toHaveCount(0) // the draft is empty

  // The thread shows it as a message with a chip, which opens the file the backend keeps.
  const mark = userRows(page).last().getByTestId("image-mark")
  await expect(mark).toHaveText("Image #1")
  await mark.click()
  await loaded(page, 260)
  await page.keyboard.press("Escape")

  // Back to a model that reads images: the next message goes inline.
  await chooseModel(page, "Alpha")
  await pick(page, [file("inline-again.png", png(240, 160, [160, 90, 60]))])
  await ready(page, 1)
  await expect(warning(page)).toHaveCount(0)
  await page.getByTestId("send").click()
  await expect.poll(() => sends().length, { timeout: 10_000 }).toBe(sentBefore + 2)
  expect(sends()[sentBefore + 1]!.text).toBeUndefined()
  expect(sends()[sentBefore + 1]!.content).toHaveLength(2)
  await settled(page)
})

test("an older pi-live: the paths go and the box says nothing", async ({ page }) => {
  const before = stored()
  const sentBefore = sends(older).length
  await toChat(page, "oldpispace", { theme: "dark" })
  await pick(page, [file("old-pi.png", png(220, 150, [60, 160, 160]))])
  await ready(page, 1)
  await expect(warning(page)).toHaveCount(0)
  await input(page).click()
  await page.keyboard.press("End")
  await page.keyboard.type("look")
  await page.getByTestId("send").click()
  const [path1] = newFiles(before)
  await expect.poll(() => sends(older).length, { timeout: 10_000 }).toBe(sentBefore + 1)
  const asked = sends(older)[sentBefore]!
  expect(asked.content).toBeUndefined()
  expect(asked.text).toBe(`[Image #1: ${path1}] look`)
  await settled(page, older)
  const mark = userRows(page).last().getByTestId("image-mark")
  await expect(mark).toHaveText("Image #1")
  await mark.click()
  await loaded(page, 220)
})

test("a message too big for pi-live's line goes by paths whole, nothing is refused, and the next one goes inline again", async ({ page }) => {
  test.setTimeout(90_000)
  const before = stored()
  const sentBefore = sends().length
  await toChat(page, "inlinespace", { theme: "dark" })
  // Two pictures of about 430 KB each: together over the 1 MiB pi-live takes in a line once they are base64.
  await pick(page, [file("big-1.png", noise(380, 380)), file("big-2.png", noise(380, 380))])
  await ready(page, 2)
  const files = newFiles(before)
  expect(files).toHaveLength(2)
  expect(files.reduce((sum, f) => sum + 4 * Math.ceil(fs.statSync(f).size / 3), 0)).toBeGreaterThan(1024 * 1024)
  await expect(warning(page)).toHaveCount(0) // the model sees images: this is about size, and the box does not say anything
  await input(page).click()
  await page.keyboard.press("End")
  await page.keyboard.type("both")
  await page.getByTestId("send").click()
  await expect.poll(() => sends().length, { timeout: 20_000 }).toBe(sentBefore + 1)
  const asked = sends()[sentBefore]!
  expect(asked.content).toBeUndefined()
  // Which file is which is the order the box had them in; the paths are the folder's.
  expect(asked.text).toMatch(/^\[Image #1: [^\]]+\] \[Image #2: [^\]]+\] both$/)
  for (const f of files) expect(asked.text).toContain(f)
  expect(agent.overlong).toBe(0) // the line never went out: pi-live never had a connection ended
  await settled(page)
  await expect(userRows(page).last().getByTestId("image-mark")).toHaveText(["Image #1", "Image #2"])
  await expect(page.getByTestId("composer-error")).toHaveCount(0)

  await pick(page, [file("small.png", png(120, 90))])
  await ready(page, 1)
  await page.getByTestId("send").click()
  await expect.poll(() => sends().length, { timeout: 10_000 }).toBe(sentBefore + 2)
  expect(sends()[sentBefore + 1]!.content).toHaveLength(2)
  await settled(page)
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test("pick, send with the button, a tap on the bubble's chip opens the picture over the screen, and the warning fits the width", async ({ page }) => {
    const sentBefore = sends().length
    await toChat(page, "inlinespace", { theme: "dark", phone: true })
    await input(page).tap()
    await page.keyboard.type("what do you make of")
    await pick(page, [file("inline-phone.png", png(360, 480, [200, 80, 140]))], true)
    await ready(page, 1)
    await expect(input(page)).toHaveValue("what do you make of [Image #1] ")
    await page.screenshot({ path: `${SHOTS}/dev47-composer-dark-390.png` })

    await chooseModel(page, "Beta")
    await expect(warning(page)).toHaveText(warningFor("Beta"))
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    const w = await warning(page).boundingBox()
    expect(w!.x).toBeGreaterThanOrEqual(0)
    expect(w!.x + w!.width).toBeLessThanOrEqual(390)
    await page.screenshot({ path: `${SHOTS}/dev47-warning-dark-390.png` })
    await chooseModel(page, "Alpha")
    await expect(warning(page)).toHaveCount(0)

    await page.getByTestId("send").tap()
    await expect.poll(() => sends().length, { timeout: 10_000 }).toBe(sentBefore + 1)
    expect(sends()[sentBefore]!.content).toHaveLength(2)
    await settled(page)
    const mark = userRows(page).last().getByTestId("image-mark")
    await expect(mark).toHaveText("Image #1")
    await page.screenshot({ path: `${SHOTS}/dev47-bubble-dark-390.png` })
    await mark.tap()
    await loaded(page, 360)
    await opened(page)
    expect(await page.getByTestId("image-viewer").boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 })
    await page.screenshot({ path: `${SHOTS}/dev47-viewer-dark-390.png` })
    await page.getByTestId("image-viewer-close").tap()
    await expect(page.getByTestId("image-viewer")).toHaveCount(0)
  })
})

test("after the lifetime of the files in the backend's folder a message that went by paths says expired, and one that went inside still shows its pictures", async ({ page }) => {
  await toChat(page, "inlinespace", { theme: "dark" })
  const marks = userRows(page).locator('[data-testid="image-mark"]')
  await expect(marks.first()).toBeVisible()
  const files = stored().map((n) => path.join(imageDir(), n))
  // The files must be older than the tiny lifetime the backend is about to start with: it sweeps at start.
  await expect.poll(() => Date.now() - Math.max(...files.map((f) => fs.statSync(f).mtimeMs)), { timeout: 15_000 }).toBeGreaterThan(TINY_LIFETIME_HOURS * 3_600_000 + 500)
  try {
    await restartBackend(root(), { HERDR_WEB_IMAGE_TTL_HOURS: String(TINY_LIFETIME_HOURS) })
    expect(stored()).toEqual([]) // every file of the folder is gone
    await expect(input(page)).toBeEnabled({ timeout: 30_000 })

    // The thread is made again from the session: the message that went by paths has lost its picture ...
    const expired = userRows(page).filter({ hasText: "what is this" }).getByTestId("image-mark")
    await expect(expired).toHaveText("Image #1 · expired", { timeout: 20_000 })
    await expired.click()
    await expect(page.getByTestId("image-viewer-gone")).toHaveText("This image has expired.")
    await page.getByTestId("image-viewer-close").click()

    // ... and the ones that went inside the message have not: the session file has them.
    const inside = userRows(page).filter({ hasText: "What is wrong in" }).getByTestId("image-mark")
    await expect(inside).toHaveText(["Image #1", "Image #2"])
    await expect(inside.first()).toHaveAttribute("data-state", "ready")
    await inside.nth(1).click()
    await loaded(page, 480)
    await opened(page)
    await page.screenshot({ path: `${SHOTS}/dev47-after-lifetime-dark-1440.png` })
    await page.keyboard.press("Escape")
    await reloadToChat(page)
    await expect(userRows(page).filter({ hasText: "What is wrong in" }).getByTestId("image-mark").first()).toHaveAttribute("data-state", "ready", { timeout: 20_000 })
  } finally {
    await restartBackend(root()) // the lifetime every other spec expects
  }
})
