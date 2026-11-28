// Images in the composer and the thread, on fixtures (/dev/chat, no core; a made-up upload and rows put into the thread): the picker, a
// paste and a drop each add an image; the chips of the composer, Remove both ways, the refusals; the chips of a sent message in the
// bubble and the pending list; the viewer, expired pictures; and files dragged over the page, which only the composer's box takes.
// Light and dark at 1440 and 390 px, screenshots in /tmp/hw-shots/dev45-*. What reaches pi, and the real downscale, upload and
// expiry, are checked against the real backend in terminal-images.spec.ts.
import fs from "node:fs"
import { expect, test, type Locator, type Page } from "@playwright/test"
import { dragFiles, file, gif, pastePicture, png } from "./images"

const SHOTS = "/tmp/hw-shots"
test.use({ trace: "off", permissions: ["clipboard-read", "clipboard-write"] })
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }))

const input = (page: Page) => page.getByTestId("composer-input")
const chips = (page: Page) => page.getByTestId("image-chip")
const marks = (page: Page) => page.getByTestId("image-mark")
const error = (page: Page) => page.getByTestId("composer-error")

const READY = `${"A".repeat(21)}a.png` // the backend has it
const GONE = `${"A".repeat(21)}b.png` // the row says its file is gone
const LOST = `${"A".repeat(21)}c.png` // the row says it is there, and the backend says 404
const PICTURE = png(640, 360)
const HOUR = 3_600_000

async function open(page: Page, opts: { theme?: "light" | "dark"; width: number; height?: number; scenario?: string }) {
  await page.addInitScript((t) => localStorage.setItem("herdr-web.theme", t), opts.theme ?? "dark")
  await page.setViewportSize({ width: opts.width, height: opts.height ?? 900 })
  // The backend is not there: the picture of an id is whatever this answers.
  await page.route("**/api/images/*", (route) => {
    const cors = { "access-control-allow-origin": new URL(route.request().url()).hostname === "localhost" ? "http://localhost:14000" : "*", "access-control-allow-credentials": "true" }
    if (route.request().url().endsWith(LOST)) return route.fulfill({ status: 404, headers: cors, contentType: "application/json", body: JSON.stringify({ error: "This image has expired." }) })
    return route.fulfill({ status: 200, headers: cors, contentType: "image/png", body: PICTURE })
  })
  await page.goto("/dev/chat")
  await page.getByTestId("dev-chat").waitFor()
  await page.getByTestId(`scenario-${opts.scenario ?? "empty"}`).click()
  await expect(page.getByTestId("dev-chat")).toHaveAttribute("data-scenario", opts.scenario ?? "empty")
  await expect(input(page)).toBeVisible()
}

/** A user's message with pictures, and a message waiting to be taken, put into the thread as the backend's rows would be. */
async function putMessages(page: Page) {
  await page.evaluate(
    ({ ready, gone, lost, now }) => {
      const dev = (window as unknown as { __devChat: { store: { getState(): { seq: number; live: unknown }; apply(change: unknown): unknown } } }).__devChat
      const s = dev.store.getState()
      dev.store.apply({
        type: "update",
        seq: s.seq + 1,
        rows: [
          { kind: "user", id: "u-pics", at: now, text: "Why does this chart look wrong? [Image #1] is today's, [Image #2] is last week's, and [Image #3] was in the ticket.", images: 3, imageIds: [{ n: 1, id: ready, expiresAt: now + 40 * 3_600_000 }, { n: 2, id: gone, expiresAt: null }, { n: 3, id: lost, expiresAt: now + 3_600_000 }] },
          { kind: "assistant", id: "a-pics", at: now, text: "The first one has the axis starting at 40, which makes the drop look bigger than it is.", model: null, effort: null },
          { kind: "user", id: "u-alone", at: now, text: "[Image #1]", images: 1, imageIds: [{ n: 1, id: ready, expiresAt: now + 40 * 3_600_000 }] },
        ],
        live: { ...(s.live as object), pending: [{ id: "p1", text: "and what about [Image #1]?", mode: "steer", imageIds: [{ n: 1, id: ready, expiresAt: now + 40 * 3_600_000 }] }] },
      })
    },
    { ready: READY, gone: GONE, lost: LOST, now: Date.now() },
  )
  await expect(marks(page)).toHaveCount(5) // 3 + 1 in the rows, 1 pending
}

/** The viewer has finished opening (its fade and zoom are over), so that a screenshot shows it as it stays. */
const opaque = (page: Page) => expect.poll(() => page.getByTestId("image-viewer").evaluate((el) => el.getAnimations({ subtree: true }).length), { timeout: 3000 }).toBe(0)

const shots: Array<[string, number, "light" | "dark"]> = [
  ["light-1440", 1440, "light"],
  ["dark-1440", 1440, "dark"],
  ["dark-390", 390, "dark"],
  ["light-390", 390, "light"],
]

for (const [name, width, theme] of shots) {
  test(`a sent message's markers are chips in the bubble and the pending list; the expired one is muted, ${name}`, async ({ page }) => {
    await open(page, { width, theme })
    await putMessages(page)
    const first = page.getByTestId("row-user").first()
    await expect(first.getByTestId("image-mark")).toHaveText(["Image #1", "Image #2 · expired", "Image #3"])
    await expect(first.getByTestId("image-mark").nth(1)).toHaveAttribute("data-state", "expired")
    await expect(first.getByTestId("image-mark").nth(0)).toHaveAttribute("data-state", "ready")
    // in the run of the text, whole: the line still reads as a sentence
    await expect(first.locator("[data-slot=bubble-content]")).toContainText("Why does this chart look wrong?")
    await expect(first).toContainText("3 images attached")
    await expect(page.getByTestId("pending-message").getByTestId("image-mark")).toHaveText(["Image #1"])
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    // the muted one is not the colour of the others
    const colours = await first.getByTestId("image-mark").evaluateAll((els) => els.map((el) => getComputedStyle(el).color))
    expect(colours[1]).not.toBe(colours[0])
    expect(colours[0]).toBe(colours[2])
    await page.screenshot({ path: `${SHOTS}/dev45-bubble-${name}.png` })
  })
}

test("a tap on a chip opens the picture from the backend, labelled and with Close; Esc and Close shut it; the chip's own text did not change", async ({ page }) => {
  await open(page, { width: 1440, theme: "light" })
  await putMessages(page)
  await marks(page).first().click()
  const viewer = page.getByTestId("image-viewer")
  await expect(viewer).toBeVisible()
  await expect(page.getByTestId("image-viewer-title")).toHaveText("Image #1")
  const image = page.getByTestId("image-viewer-image")
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(640)
  expect(await image.getAttribute("src")).toMatch(new RegExp(`/api/images/${READY}$`))
  const box = await image.boundingBox()
  expect(box!.width).toBeLessThanOrEqual(1440)
  await opaque(page)
  await page.screenshot({ path: `${SHOTS}/dev45-viewer-light-1440.png` })
  await page.keyboard.press("Escape")
  await expect(viewer).toHaveCount(0)
  await marks(page).first().click()
  await page.getByTestId("image-viewer-close").click()
  await expect(viewer).toHaveCount(0)
  await expect(marks(page).first()).toBeFocused() // back where it was
})

test("the viewer, dark, at 1440", async ({ page }) => {
  await open(page, { width: 1440, theme: "dark" })
  await putMessages(page)
  await marks(page).first().click()
  await expect.poll(() => page.getByTestId("image-viewer-image").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(640)
  await opaque(page)
  await page.screenshot({ path: `${SHOTS}/dev45-viewer-dark-1440.png` })
})

test("an expired chip opens a viewer that says so, and asks the backend for nothing", async ({ page }) => {
  await open(page, { width: 1440, theme: "dark" })
  const asked: string[] = []
  page.on("request", (r) => r.url().includes("/api/images/") && asked.push(r.url()))
  await putMessages(page)
  await marks(page).nth(1).click()
  await expect(page.getByTestId("image-viewer-title")).toHaveText("Image #2")
  await expect(page.getByTestId("image-viewer-gone")).toHaveText("This image has expired.")
  await expect(page.getByTestId("image-viewer-image")).toHaveCount(0)
  expect(asked.filter((u) => u.endsWith(GONE))).toEqual([])
  await opaque(page)
  await page.screenshot({ path: `${SHOTS}/dev45-viewer-expired-dark-1440.png` })
})

test("a picture the backend has lost, though the row says it is there, is learned to be expired: the viewer says so and the chip goes muted", async ({ page }) => {
  await open(page, { width: 1440, theme: "dark" })
  await putMessages(page)
  const third = page.getByTestId("row-user").first().getByTestId("image-mark").nth(2)
  await expect(third).toHaveAttribute("data-state", "ready")
  await third.click()
  await expect(page.getByTestId("image-viewer-gone")).toHaveText("This image has expired.")
  await expect(third).toHaveAttribute("data-state", "expired")
  await page.getByTestId("image-viewer-close").click()
  await expect(third).toHaveText("Image #3 · expired")
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test("a tap on a chip opens the picture over the whole screen, and Close shuts it", async ({ page }) => {
    await open(page, { width: 390, height: 844, theme: "dark" })
    await putMessages(page)
    await marks(page).first().tap()
    const viewer = page.getByTestId("image-viewer")
    await expect(viewer).toBeVisible()
    await expect.poll(() => page.getByTestId("image-viewer-image").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(640)
    // the screen, once the dialog has finished opening
    await expect.poll(async () => (await viewer.boundingBox())!, { timeout: 3000 }).toEqual({ x: 0, y: 0, width: 390, height: 844 })
    const image = (await page.getByTestId("image-viewer-image").boundingBox())!
    expect(image.x).toBeGreaterThanOrEqual(0)
    expect(image.x + image.width).toBeLessThanOrEqual(390)
    await opaque(page)
    await page.screenshot({ path: `${SHOTS}/dev45-viewer-dark-390.png` })
    await page.getByTestId("image-viewer-close").tap()
    await expect(viewer).toHaveCount(0)
  })

  test("the picker adds images; the chips fit the width of the box, and a tap on one opens the picture as it was picked", async ({ page }) => {
    await open(page, { width: 390, height: 844, theme: "dark" })
    await input(page).tap()
    const chooser = page.waitForEvent("filechooser")
    await page.getByTestId("attach").tap()
    await (await chooser).setFiles([file("kitchen.png", png(800, 600)), file("a-very-long-name-for-a-screenshot-from-a-phone-2026-11-28.png", png(300, 200, [40, 120, 200]))])
    await expect(chips(page)).toHaveCount(2)
    await expect(input(page)).toHaveValue("[Image #1] [Image #2] ")
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await expect(chips(page).first()).toHaveAttribute("data-state", "uploading")
    await page.screenshot({ path: `${SHOTS}/dev45-composer-uploading-dark-390.png` })
    await expect(chips(page).first()).toHaveAttribute("data-state", "ready", { timeout: 5000 })
    await expect(chips(page).nth(1)).toHaveAttribute("data-state", "ready", { timeout: 5000 })
    await page.screenshot({ path: `${SHOTS}/dev45-composer-ready-dark-390.png` })
    await page.getByTestId("image-chip-open").first().tap()
    await expect(page.getByTestId("image-viewer-title")).toHaveText("Image #1")
    expect(await page.getByTestId("image-viewer-image").getAttribute("src")).toMatch(/^blob:/)
    await expect.poll(() => page.getByTestId("image-viewer-image").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(800)
    await page.getByTestId("image-viewer-close").tap()
    await expect(chips(page)).toHaveCount(2)
  })
})

test("the picker, a real paste and a real drop each add an image, in order, with markers; Remove takes the chip and its marker, and deleting the marker takes the chip", async ({ page }) => {
  await open(page, { width: 1440, theme: "light" })
  await input(page).click()
  await page.keyboard.type("compare")
  // the picker
  const chooser = page.waitForEvent("filechooser")
  await page.getByTestId("attach").click()
  await (await chooser).setFiles([file("a.png", png(300, 200)), file("b.gif", gif())])
  await expect(chips(page)).toHaveText(["Image #1 · a.png", "Image #2 · b.gif"])
  await expect(input(page)).toHaveValue("compare [Image #1] [Image #2] ")
  // a paste: the clipboard has a picture and no text, and the caret is in the box
  await input(page).click()
  await page.keyboard.press("End")
  await pastePicture(page, png(200, 200, [60, 160, 90]))
  await expect(chips(page)).toHaveCount(3)
  await expect(chips(page).nth(2)).toContainText("Image #3")
  await expect(input(page)).toHaveValue("compare [Image #1] [Image #2] [Image #3] ")
  // a drop on the box: the drop state shows while the files are over it
  const dropped = file("d.png", png(120, 120, [90, 60, 160]))
  await dragFiles(page, [dropped], input(page), { drop: false })
  await expect(page.getByTestId("drop-overlay")).toHaveText("Drop images to attach")
  await dragFiles(page, [dropped], input(page))
  await expect(page.getByTestId("drop-overlay")).toHaveCount(0)
  await expect(chips(page)).toHaveCount(4)
  await expect(chips(page).nth(3)).toContainText("Image #4 · d.png")
  await expect(input(page)).toHaveValue("compare [Image #1] [Image #2] [Image #3] [Image #4] ")
  await expect(chips(page).first()).toHaveAttribute("data-state", "ready", { timeout: 5000 })
  await page.screenshot({ path: `${SHOTS}/dev45-composer-chips-light-1440.png` })

  // Remove takes the marker with it; the numbers of the others do not change
  await page.getByRole("button", { name: "Remove Image #2" }).click()
  await expect(input(page)).toHaveValue("compare [Image #1] [Image #3] [Image #4] ")
  await expect(chips(page)).toHaveText(["Image #1 · a.png", /^Image #3 · /, "Image #4 · d.png"])
  // deleting a marker with the key takes the chip
  await input(page).click()
  await page.keyboard.press("End")
  await page.keyboard.press("Backspace") // the space
  await page.keyboard.press("Backspace") // the marker, whole
  await expect(input(page)).toHaveValue("compare [Image #1] [Image #3] ")
  await expect(chips(page)).toHaveCount(2)
  // the next one is never #2 or #4 again
  await pastePicture(page, png(80, 80))
  await expect(chips(page).last()).toContainText("Image #5")
})

test("a file that cannot be attached says why in one line and the others go on; a sixth image is refused", async ({ page }) => {
  await open(page, { width: 1440, theme: "dark" })
  const big = file("big.png", Buffer.alloc(20 * 1024 * 1024 + 1, 1))
  const heic = file("photo.heic", Buffer.from("ftypheic"))
  const text = file("notes.txt", Buffer.from("not a picture"))
  const good = file("good.png", png(100, 100))
  const chooser = page.waitForEvent("filechooser")
  await page.getByTestId("attach").click()
  await (await chooser).setFiles([big, heic, text, good])
  await expect(chips(page)).toHaveText(["Image #1 · good.png"])
  await expect(error(page)).toHaveText("big.png is over 20 MB. HEIC images can't be sent. Export it as JPEG or PNG. Only PNG, JPEG, WebP and GIF images can be sent.")
  await page.screenshot({ path: `${SHOTS}/dev45-composer-refused-dark-1440.png` })
  // five fit, a sixth does not
  const five = Array.from({ length: 5 }, (_, i) => file(`n${i}.png`, png(60 + i, 60)))
  const again = page.waitForEvent("filechooser")
  await page.getByTestId("attach").click()
  await (await again).setFiles(five)
  await expect(chips(page)).toHaveCount(5)
  await expect(error(page)).toHaveText("A message takes at most 5 images.")
  // a good add takes the sentence away
  await page.getByRole("button", { name: "Remove Image #1" }).click()
  const third = page.waitForEvent("filechooser")
  await page.getByTestId("attach").click()
  await (await third).setFiles([good])
  await expect(chips(page)).toHaveCount(5)
  await expect(error(page)).toHaveCount(0)
})

test("Send waits for the uploads, and a message of images alone can be sent", async ({ page }) => {
  await open(page, { width: 1440, theme: "dark" })
  const chooser = page.waitForEvent("filechooser")
  await page.getByTestId("attach").click()
  await (await chooser).setFiles([file("a.png", png(300, 200))])
  await expect(input(page)).toHaveValue("[Image #1] ")
  await expect(page.getByTestId("send")).toBeDisabled() // going up
  await expect(page.getByTestId("image-chip-progress")).toBeVisible()
  await expect(chips(page).first()).toHaveAttribute("data-state", "ready", { timeout: 5000 })
  await expect(page.getByTestId("send")).toBeEnabled()
  await page.getByTestId("send").click()
  await expect(page.getByTestId("row-user")).toHaveCount(1)
  await expect(input(page)).toHaveValue("")
  await expect(chips(page)).toHaveCount(0)
})

test.describe("files dragged over the page", () => {
  test("only the box takes them: elsewhere the pointer says no, nothing is attached, no drop state shows, and the page stays where it is", async ({ page }) => {
    await page.addInitScript(() => {
      // What the browser would do with each drag, as the page left it once its own handlers ran.
      const w = window as unknown as { __drags: { type: string; prevented: boolean; effect: string | undefined }[] }
      w.__drags = []
      for (const type of ["dragover", "drop"]) window.addEventListener(type, (e) => setTimeout(() => w.__drags.push({ type, prevented: e.defaultPrevented, effect: (e as DragEvent).dataTransfer?.dropEffect }), 0), true)
    })
    await open(page, { width: 1440, theme: "dark", scenario: "every" })
    const dragged = () => page.evaluate(() => (window as unknown as { __drags: unknown[] }).__drags)
    const reset = () => page.evaluate(() => ((window as unknown as { __drags: unknown[] }).__drags = []))
    const here = page.url()
    const dropped = file("outside.png", png(100, 100))

    // over the thread, the top bar and the composer's own edge: cancelled, with the "no" pointer; the browser then fires no drop
    const outside: [Locator, { x: number; y: number } | undefined][] = [
      [page.getByTestId("row-user").first(), undefined],
      [page.getByTestId("dev-chat").locator("div").first(), undefined],
      [page.getByTestId("composer"), { x: 6, y: 20 }], // in the padding beside the box
    ]
    for (const [where, at] of outside) {
      await reset()
      await dragFiles(page, [dropped], where, { at })
      await expect(page.getByTestId("drop-overlay")).toHaveCount(0)
      await expect.poll(async () => (await dragged() as unknown[]).length).toBeGreaterThan(0)
      const seen = (await dragged()) as { type: string; prevented: boolean; effect: string }[]
      for (const s of seen) expect(s).toMatchObject({ type: "dragover", prevented: true, effect: "none" })
    }
    expect(page.url()).toBe(here)
    await expect(chips(page)).toHaveCount(0)
    await expect(input(page)).toHaveValue("")

    // a drop event that does come (some browsers send one) is cancelled too, and adds nothing
    await reset()
    const prevented = await page.getByTestId("row-user").first().evaluate((el) => {
      const dt = new DataTransfer()
      dt.items.add(new File(["x"], "x.png", { type: "image/png" }))
      return !el.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }))
    })
    expect(prevented).toBe(true)
    await expect(chips(page)).toHaveCount(0)
    expect(page.url()).toBe(here)

    // the box still takes them, with the copy pointer
    await reset()
    await dragFiles(page, [dropped], input(page))
    await expect(chips(page)).toHaveCount(1)
    const inBox = (await dragged()) as { type: string; prevented: boolean; effect: string }[]
    expect(inBox.map((s) => s.type)).toContain("drop")
    for (const s of inBox) expect(s).toMatchObject({ prevented: true, effect: "copy" })
  })

  test("a drag of text is left to the browser", async ({ page }) => {
    await open(page, { width: 1440, theme: "dark" })
    const prevented = await page.getByTestId("empty-thread").evaluate((el) => {
      const dt = new DataTransfer()
      dt.setData("text/plain", "just words")
      return !el.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }))
    })
    expect(prevented).toBe(false)
  })
})

test("the composer's chip row and the viewer from it, light at 1440", async ({ page }) => {
  await open(page, { width: 1440, theme: "light" })
  await input(page).click()
  await page.keyboard.type("look at ")
  const chooser = page.waitForEvent("filechooser")
  await page.getByTestId("attach").click()
  await (await chooser).setFiles([file("chart.png", png(900, 500, [40, 120, 200]))])
  await expect(chips(page).first()).toHaveAttribute("data-state", "ready", { timeout: 5000 })
  await page.getByTestId("image-chip-open").click()
  await expect(page.getByTestId("image-viewer-title")).toHaveText("Image #1")
  await expect(page.getByTestId("image-viewer")).toContainText("chart.png")
  await expect.poll(() => page.getByTestId("image-viewer-image").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(900)
  await opaque(page)
  await page.screenshot({ path: `${SHOTS}/dev45-composer-viewer-light-1440.png` })
  await page.keyboard.press("Escape")
  await expect(page.getByTestId("image-viewer")).toHaveCount(0)
  await expect(chips(page)).toHaveCount(1) // looking is not removing
})
