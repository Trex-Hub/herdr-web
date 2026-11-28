import fs from "node:fs"
import path from "node:path"
import { expect, request, test, type Page } from "@playwright/test"
import { scratchEnv } from "../../../scripts/scratch-env.mjs"
import { BACKEND_PORT } from "../playwright.config"
import { PASSPHRASE, startBackend, stopBackend, waitFor } from "./global-setup"
import { file, gif, pastePicture, png, pngSize } from "./images"
import { addSpace, hc, liveDir, root } from "./scratch"
import { StandIn } from "./stand-in"

// Images against the real backend, a scratch core and a stand-in for pi-live that records every `send` it is asked for (DEV-45): a
// pasted picture and one from the picker reach pi as `[Image #n: <path>]` in order, in the folder the backend keeps; the real
// downscale (a 2400 px picture is stored at 2000, a GIF as it is); the bubble's chips open the real pictures through the sign-in
// cookie, also after a reload; a file the backend refuses; and the lifetime: after a restart with a tiny one the file is gone, the
// chip says expired, and a draft with that image is refused with its sentence. No pi and no model.
// (Named so that it runs after shell.spec.ts, which expects the core's herdr-app doc at version 0: this spec adds a space.)

const osc = (state: string) => `printf '\\033]7501;state=${state}:app=pi\\007'`
const SHOTS = "/tmp/hw-shots"
const TINY_LIFETIME_HOURS = 0.001 // 3.6 seconds

test.use({ permissions: ["clipboard-read", "clipboard-write"] })
test.describe.configure({ mode: "serial" })

const started: string[] = []
let agent: StandIn
let address = ""
let sessions = ""

test.beforeAll(async () => {
  const folder = fs.mkdtempSync(path.join(root(), "images-"))
  sessions = path.join(folder, "sessions")
  await addSpace({ id: "sp-images", name: "imagespace", folder })
  await fs.promises.mkdir(SHOTS, { recursive: true })
  address = (JSON.parse(hc("run", "--bg", "--name", "images-agent", "--keep", "--no-parent", "--label", "herdr.space=sp-images", "--label", "herdr.seen=0", "--", "sh", "-c", `${osc("idle")}; sleep 600`)) as { address: string }).address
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

/** The folder the backend keeps images in, as it names it in the text it sends (the real path: on macOS /tmp is under /private). */
const imageDir = () => fs.realpathSync(scratchEnv(root()).HERDR_WEB_IMAGE_DIR!)
const stored = () => fs.readdirSync(imageDir()).sort()
/** Every message the stand-in was asked to send, in order. */
const sent = () => agent.actions.flatMap((a) => (a.op === "send" ? [a.text] : []))
const input = (page: Page) => page.getByTestId("composer-input")
const chips = (page: Page) => page.getByTestId("image-chip")
const marks = (page: Page) => page.getByTestId("image-mark")
const userRows = (page: Page) => page.getByTestId("row-user")
const pathOf = (name: string) => path.join(imageDir(), name)
/** The new files in the folder since `before`, as full paths. */
const newFiles = (before: string[]) => stored().filter((n) => !before.includes(n)).map(pathOf)

async function toChat(page: Page, opts: { theme?: "light" | "dark"; phone?: boolean } = {}) {
  await page.addInitScript((t) => localStorage.setItem("herdr-web.theme", t), opts.theme ?? "dark")
  if (!opts.phone) await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/login")
  await page.getByLabel("Passphrase").fill(PASSPHRASE)
  await page.getByRole("button", { name: "Sign in" }).click()
  await page.getByTestId("space-row").filter({ hasText: "imagespace" }).click()
  // The shell is not laid out for a phone yet; the sidebar steps aside so that the chat has the width.
  if (opts.phone) await page.getByRole("button", { name: "Collapse sidebar" }).tap()
  await expect(page.getByTestId("view-toggle")).toBeVisible({ timeout: 10_000 })
  await page.getByTestId("view-chat").click()
  await expect(page.getByTestId("composer")).toBeVisible({ timeout: 10_000 })
  await expect(input(page)).toBeEnabled()
}

/** The picker, as a person uses it. */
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

/** The picture a viewer shows has loaded: it was fetched with the sign-in cookie, since the backend answers nothing else. */
const loaded = (page: Page, width: number) => expect.poll(() => page.getByTestId("image-viewer-image").evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 10_000 }).toBe(width)
const opened = (page: Page) => expect.poll(() => page.getByTestId("image-viewer").evaluate((el) => el.getAnimations({ subtree: true }).length), { timeout: 3000 }).toBe(0)

test("a screenshot pasted into a question and a picture from the picker reach pi as paths, in order; the bubble's chips open the real pictures, also after a reload", async ({ page }) => {
  const before = stored()
  const responses: { url: string; status: number }[] = []
  page.on("response", (r) => r.url().includes("/api/images/") && responses.push({ url: r.url(), status: r.status() }))
  const picked = png(480, 320, [40, 120, 200])
  const sentBefore = sent().length
  await toChat(page, { theme: "light" })

  await input(page).click()
  await page.keyboard.type("What is wrong in ")
  await pastePicture(page, png(300, 200))
  await expect(chips(page)).toHaveCount(1)
  await page.keyboard.type("compared with ")
  await pick(page, [file("second.png", picked)])
  await ready(page, 2)
  await input(page).click()
  await page.keyboard.press("End")
  await page.keyboard.type("?")
  await expect(input(page)).toHaveValue("What is wrong in [Image #1] compared with [Image #2] ?")
  await page.screenshot({ path: `${SHOTS}/dev45-stand-in-composer-light-1440.png` })

  // The uploads are in the backend's folder, mode 0600: the first is the paste, the second the file as it was picked.
  const files = newFiles(before)
  expect(files).toHaveLength(2)
  const bySize = (w: number) => files.find((f) => f.endsWith(".png") && pngSize(fs.readFileSync(f)).width === w)!
  const [first, second] = [bySize(300), bySize(480)]
  expect(first).toBeTruthy()
  expect(fs.readFileSync(second)).toEqual(picked)
  for (const f of files) {
    expect(path.dirname(f)).toBe(imageDir())
    expect(path.basename(f)).toMatch(/^[A-Za-z0-9_-]{22}\.png$/)
    expect(fs.statSync(f).mode & 0o777).toBe(0o600)
  }

  await page.keyboard.press("Enter")
  await expect.poll(() => sent().slice(sentBefore), { timeout: 10_000 }).toEqual([`What is wrong in [Image #1: ${first}] compared with [Image #2: ${second}] ?`])
  await settled(page)
  await expect(chips(page)).toHaveCount(0)

  // In the thread the paths are gone: the bubble has the two markers as chips, in place.
  const row = userRows(page).last()
  await expect(row.getByTestId("image-mark")).toHaveText(["Image #1", "Image #2"])
  await expect(row.locator("[data-slot=bubble-content]")).toHaveText("What is wrong in Image #1 compared with Image #2 ?")
  await expect(row.getByTestId("image-mark").first()).toHaveAttribute("data-state", "ready")
  await page.screenshot({ path: `${SHOTS}/dev45-stand-in-bubble-light-1440.png` })

  // A tap opens the picture, as the backend has it.
  await row.getByTestId("image-mark").nth(1).click()
  await expect(page.getByTestId("image-viewer-title")).toHaveText("Image #2")
  await loaded(page, 480)
  await opened(page)
  await page.screenshot({ path: `${SHOTS}/dev45-stand-in-viewer-light-1440.png` })
  await page.keyboard.press("Escape")
  await expect(page.getByTestId("image-viewer")).toHaveCount(0)
  expect(responses.filter((r) => r.url.endsWith(path.basename(second))).map((r) => r.status)).toContain(200)

  // The backend answers a picture to someone who is signed in, and 401 to a request that carries no cookie: it is the cookie that got it to the <img>.
  const stranger = await request.newContext()
  try {
    const answer = await stranger.get(`http://127.0.0.1:${BACKEND_PORT}/api/images/${path.basename(second)}`)
    expect(answer.status()).toBe(401)
  } finally {
    await stranger.dispose()
  }

  // After a reload the picture is still there to open.
  await page.reload()
  await expect(page.getByTestId("view-toggle")).toBeVisible({ timeout: 15_000 })
  await page.getByTestId("view-chat").click()
  await expect(page.getByTestId("composer")).toBeVisible({ timeout: 10_000 })
  const again = userRows(page).last().getByTestId("image-mark")
  await expect(again).toHaveText(["Image #1", "Image #2"])
  await again.first().click()
  await loaded(page, 300)
})

test("a picture over 2000 px is stored at 2000 and a GIF as it is; images alone are a message, and the paths are all there is", async ({ page }) => {
  const before = stored()
  const sentBefore = sent().length
  const big = png(2400, 1200, [60, 160, 90])
  const animated = gif()
  await toChat(page, { theme: "dark" })

  await pick(page, [file("wide.png", big), file("dot.gif", animated)])
  await ready(page, 2)
  await expect(input(page)).toHaveValue("[Image #1] [Image #2] ")
  await expect(page.getByTestId("send")).toBeEnabled()

  const files = newFiles(before)
  const wide = files.find((f) => f.endsWith(".png"))!
  const dot = files.find((f) => f.endsWith(".gif"))!
  expect(pngSize(fs.readFileSync(wide))).toEqual({ width: 2000, height: 1000 }) // drawn down by the browser, in its own type
  expect(fs.readFileSync(dot)).toEqual(animated) // never redrawn

  await page.getByTestId("send").click()
  await expect.poll(() => sent().slice(sentBefore), { timeout: 10_000 }).toEqual([`[Image #1: ${wide}] [Image #2: ${dot}]`])
  await settled(page)
  await expect(userRows(page).last().getByTestId("image-mark")).toHaveText(["Image #1", "Image #2"])
  await expect(userRows(page).last().getByText("2 images attached")).toHaveCount(0) // the agent's count is of image blocks: there are none, the paths are text
})

test("a file the backend refuses takes its chip and marker away and says why; the other goes on", async ({ page }) => {
  const before = stored()
  await toChat(page, { theme: "dark" })
  // The name and type say PNG, the bytes are text: the browser cannot tell, goes up as it is, and the backend checks the bytes.
  const liar = file("liar.png", Buffer.from("this is not a picture at all"))
  await pick(page, [liar, file("fine.png", png(200, 120))])
  await expect(page.getByTestId("composer-error")).toHaveText("Only PNG, JPEG, WebP and GIF images can be sent.", { timeout: 15_000 })
  await expect(chips(page)).toHaveText(["Image #2 · fine.png"])
  await expect(input(page)).toHaveValue("[Image #2] ")
  await expect(chips(page).first()).toHaveAttribute("data-state", "ready", { timeout: 15_000 })
  expect(newFiles(before)).toHaveLength(1) // only the good one is in the folder
  await page.screenshot({ path: `${SHOTS}/dev45-stand-in-refused-dark-1440.png` })
  await page.getByRole("button", { name: "Remove Image #2" }).click()
  await expect(input(page)).toHaveValue("")
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test("pick, send with the button, and a tap on the bubble's chip opens the picture over the screen; light and dark", async ({ page }) => {
    const before = stored()
    const sentBefore = sent().length
    await toChat(page, { theme: "dark", phone: true })
    await input(page).tap()
    await page.keyboard.type("what do you make of")
    await pick(page, [file("phone.png", png(360, 480, [200, 80, 140]))], true)
    await ready(page, 1)
    await expect(input(page)).toHaveValue("what do you make of [Image #1] ")
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.screenshot({ path: `${SHOTS}/dev45-stand-in-composer-dark-390.png` })
    await page.getByTestId("send").tap()
    const [stored1] = newFiles(before)
    await expect.poll(() => sent().slice(sentBefore), { timeout: 10_000 }).toEqual([`what do you make of [Image #1: ${stored1}]`])
    await settled(page)
    const mark = userRows(page).last().getByTestId("image-mark")
    await expect(mark).toHaveText("Image #1")
    await page.screenshot({ path: `${SHOTS}/dev45-stand-in-bubble-dark-390.png` })
    await mark.tap()
    await loaded(page, 360)
    await opened(page)
    expect(await page.getByTestId("image-viewer").boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 })
    await page.screenshot({ path: `${SHOTS}/dev45-stand-in-viewer-dark-390.png` })
    await page.getByTestId("image-viewer-close").tap()
    await expect(page.getByTestId("image-viewer")).toHaveCount(0)
  })
})

/** The backend stopped and started again, with `extra` in its environment. The stand-in stays up, with its session: the backend finds it again. */
async function restartBackend(extra: Record<string, string> = {}) {
  stopBackend(root())
  await waitFor("the backend to stop", async () => !(await fetch(`http://127.0.0.1:${BACKEND_PORT}/health`).then((r) => r.ok).catch(() => false)))
  startBackend(root(), undefined, extra)
  await waitFor("the backend", async () => (await fetch(`http://127.0.0.1:${BACKEND_PORT}/health`)).ok)
}

test("after the lifetime the file is gone, the chip says expired and the viewer says so; a draft that still holds the image is refused with its sentence", async ({ page }) => {
  const before = stored()
  const sentBefore = sent().length
  await toChat(page, { theme: "dark" })

  // One picture is sent, one waits in the box, both put up while the lifetime is the default (48 hours).
  await pick(page, [file("sent.png", png(220, 140))])
  await ready(page, 1)
  await input(page).click()
  await page.keyboard.type("this one first")
  await page.keyboard.press("Enter")
  await expect.poll(() => sent().length, { timeout: 10_000 }).toBe(sentBefore + 1)
  await settled(page)
  await expect(userRows(page).last().getByTestId("image-mark")).toHaveAttribute("data-state", "ready")
  await pick(page, [file("waiting.png", png(260, 160, [90, 60, 160]))])
  await ready(page, 1)
  const files = newFiles(before)
  expect(files).toHaveLength(2)

  // Let them grow older than the tiny lifetime the backend is about to start with: it sweeps at start.
  await expect.poll(() => Date.now() - Math.max(...files.map((f) => fs.statSync(f).mtimeMs)), { timeout: 15_000 }).toBeGreaterThan(TINY_LIFETIME_HOURS * 3_600_000 + 500)
  try {
    await restartBackend({ HERDR_WEB_IMAGE_TTL_HOURS: String(TINY_LIFETIME_HOURS) })
    for (const f of files) expect(fs.existsSync(f)).toBe(false) // gone from the disk
    await expect(input(page)).toBeEnabled({ timeout: 30_000 })

    // The thread is made again from the session, and the image is not there: the chip is muted, and the viewer says so.
    const mark = userRows(page).last().getByTestId("image-mark")
    await expect(mark).toHaveText("Image #1 · expired", { timeout: 20_000 })
    await expect(mark).toHaveAttribute("data-state", "expired")
    await page.screenshot({ path: `${SHOTS}/dev45-stand-in-expired-dark-1440.png` })
    await mark.click()
    await expect(page.getByTestId("image-viewer-gone")).toHaveText("This image has expired.")
    await expect(page.getByTestId("image-viewer-image")).toHaveCount(0)
    await opened(page)
    await page.screenshot({ path: `${SHOTS}/dev45-stand-in-viewer-expired-dark-1440.png` })
    await page.getByTestId("image-viewer-close").click()

    // The box still has the picture that waited in it; the page does not know it is gone until the backend says so.
    await expect(chips(page)).toHaveCount(1)
    await page.getByTestId("send").click()
    await expect(page.getByTestId("composer-error")).toHaveText("Image #1 has expired. Remove it and attach it again.")
    await expect(input(page)).toHaveValue("[Image #1] ") // the draft is as it was
    expect(sent().slice(sentBefore + 1)).toEqual([]) // nothing went to pi after the first message
    // As the sentence says: take it out, and the message goes without it.
    await page.getByRole("button", { name: "Remove Image #1" }).click()
    await expect(input(page)).toHaveValue("")
    await input(page).click()
    await page.keyboard.type("never mind the picture")
    await page.keyboard.press("Enter")
    await expect.poll(() => sent().slice(sentBefore + 1), { timeout: 10_000 }).toEqual(["never mind the picture"])
    await expect(page.getByTestId("composer-error")).toHaveCount(0)
    await settled(page)
  } finally {
    await restartBackend() // the lifetime every other spec expects
  }
})
