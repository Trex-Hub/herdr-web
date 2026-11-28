import fs from "node:fs"
import path from "node:path"
import { expect, test, type Page } from "@playwright/test"
import { scratchEnv } from "../../../scripts/scratch-env.mjs"
import { BACKEND_PORT } from "../playwright.config"
import { PASSPHRASE, restartBackend } from "./global-setup"
import { file, noise, png } from "./images"
import { addSpace, hc, liveDir, root } from "./scratch"
import { StandIn, type Action, type ContentBlock } from "./stand-in"

// DEV-47 break checks against the real backend and a scratch pi-live stand-in. No test.use: shell must run first.
const input = (page: Page) => page.getByTestId("composer-input")
const chips = (page: Page) => page.getByTestId("image-chip")
const sends = () => stand.actions.filter((a): a is Extract<Action, { op: "send" }> => a.op === "send")
const imageDir = () => fs.realpathSync(scratchEnv(root()).HERDR_WEB_IMAGE_DIR!)
const stored = () => fs.readdirSync(imageDir()).sort()
let stand: StandIn
let address: string
let spaceName: string

async function open(page: Page, phone = false) {
  await page.addInitScript(() => localStorage.setItem("herdr-web.theme", "dark"))
  await page.goto("/login")
  await page.getByLabel("Passphrase").fill(PASSPHRASE)
  await page.getByRole("button", { name: "Sign in" }).click()
  await page.getByTestId("space-row").filter({ hasText: spaceName }).click()
  if (phone) await page.getByRole("button", { name: "Collapse sidebar" }).tap()
  await chat(page)
}
async function chat(page: Page) {
  await expect(page.getByTestId("view-toggle")).toBeVisible({ timeout: 15_000 })
  await page.getByTestId("view-chat").click()
  await expect(input(page)).toBeEnabled()
}
async function pick(page: Page, files: string[], tap = false) {
  const chooser = page.waitForEvent("filechooser")
  if (tap) await page.getByTestId("attach").tap()
  else await page.getByTestId("attach").click()
  await (await chooser).setFiles(files)
  await expect(chips(page)).toHaveCount(files.length)
  for (let i = 0; i < files.length; i++) await expect(chips(page).nth(i)).toHaveAttribute("data-state", "ready", { timeout: 15_000 })
}
async function paste(page: Page, text: string) {
  await input(page).click()
  await page.evaluate((value) => navigator.clipboard.writeText(value), text)
  await page.keyboard.press("ControlOrMeta+V")
}
async function send(page: Page) {
  const count = sends().length
  await page.getByTestId("send").click()
  await expect.poll(() => sends().length, { timeout: 15_000 }).toBe(count + 1)
  return sends()[count]!
}
async function settled(page: Page) {
  await expect(input(page)).toHaveValue("")
  await stand.idle()
  await expect(page.getByTestId("stop")).toHaveCount(0, { timeout: 15_000 })
}
async function choose(page: Page, name: string) {
  await page.getByTestId("model-select").click()
  await page.getByRole("option", { name }).click()
  await expect(page.getByTestId("model-select")).toContainText(name)
}
const contentText = (a: Extract<Action, { op: "send" }>) => a.content?.find((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")?.text

type RawStand = {
  leaf: string | null
  working: boolean
  stateBody: () => Record<string, unknown>
  send: (message: Record<string, unknown>) => void
  result: (id: string) => void
  act: (action: Action) => void
  append: (...lines: string[]) => void
}
// Add a user entry as pi would and announce the new leaf; the scratch session is the only file touched.
function appendUser(raw: RawStand, id: string, content: ContentBlock[]) {
  raw.append(JSON.stringify({ type: "message", id, parentId: raw.leaf, timestamp: new Date().toISOString(), message: { role: "user", content, timestamp: Date.now() } }))
  raw.leaf = id
  raw.send({ type: "entries", leafId: id, replyDone: false })
}

test.beforeEach(async ({ context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  const folder = fs.mkdtempSync(path.join(root(), "inline-attack-"))
  spaceName = path.basename(folder).toLowerCase()
  const space = `sp-${spaceName}`
  await addSpace({ id: space, name: spaceName, folder })
  address = (JSON.parse(hc("run", "--bg", "--name", spaceName, "--keep", "--no-parent", "--label", `herdr.space=${space}`, "--", "sh", "-c", "printf '\\033]7501;state=idle:app=pi\\007'; sleep 600")) as { address: string }).address
  stand = await StandIn.connect({ liveDir: liveDir(), terminalId: address, dir: path.join(folder, "sessions"), features: ["chat", "control", "images"], stepMs: 30 })
})
test.afterEach(() => {
  stand?.close()
  if (address) { try { hc("kill", address) } catch { /* already ended */ } }
})

const lines = (marker: string) => Array.from({ length: 11 }, (_, i) => `line ${i + 1}${i === 5 ? ` ${marker}` : ""}`).join("\n")

test("a stray image marker inside a long paste forces paths, without altering the literal", async ({ page }) => {
  await open(page)
  await paste(page, lines("[Image #99]"))
  await expect(page.getByTestId("paste-chip")).toHaveCount(1)
  await pick(page, [file("attack-stray.png", png(100, 80))])
  const a = await send(page)
  expect(a.content).toBeUndefined()
  expect(a.text).toContain(lines("[Image #99]"))
  expect(a.text).toMatch(/\[Image #1: [^\]]+\]/)
  expect(stand.overlong).toBe(0)
})

test("a long paste containing the attached marker reaches pi in text order", async ({ page }) => {
  await open(page)
  await paste(page, lines("[Image #1]"))
  await pick(page, [file("attack-repeat.png", png(110, 80))])
  const a = await send(page)
  expect(contentText(a)).toContain(lines("[Image #1]"))
  expect(contentText(a)?.match(/\[Image #1\]/g)).toHaveLength(2)
  expect(a.content?.filter((b) => b.type === "image")).toHaveLength(1)
})

test("a literal marker in a paste with no attached image stays text", async ({ page }) => {
  await open(page)
  await paste(page, lines("[Image #1]"))
  const a = await send(page)
  expect(a.content).toBeUndefined()
  expect(a.text).toBe(lines("[Image #1]"))
})

test("adjacent markers are renumbered together in the order of their bytes", async ({ page }) => {
  const red = png(120, 80, [210, 30, 30])
  const blue = png(130, 80, [30, 30, 210])
  await open(page)
  await pick(page, [file("attack-red.png", red), file("attack-blue.png", blue)])
  await input(page).fill("[Image #2][Image #1]")
  const a = await send(page)
  expect(a.content).toEqual([{ type: "text", text: "[Image #1][Image #2]" }, { type: "image", data: blue.toString("base64"), mimeType: "image/png" }, { type: "image", data: red.toString("base64"), mimeType: "image/png" }])
  await settled(page)
  await expect(page.getByTestId("row-user").last().getByTestId("image-mark")).toHaveText(["Image #1", "Image #2"])
})

test("high-numbered restored markers #10 and #99 become inline #1", async ({ page }) => {
  await open(page)
  for (const n of [10, 99]) {
    const picture = png(80 + n, 80)
    await pick(page, [file(`attack-number-${n}.png`, picture)])
    const key = `herdr-web.draft.${address}`
    await expect.poll(() => page.evaluate((k) => {
      const value = localStorage.getItem(k)
      return value ? JSON.parse(value).images[0]?.id ?? null : null
    }, key)).toBeTruthy()
    // A saved draft after earlier image numbers were used and removed. Load it in a fresh tab so the first tab does not flush over it.
    const fresh = await page.context().newPage()
    try {
      await fresh.goto("/login")
      await fresh.evaluate(([k, number]) => {
        const draft = JSON.parse(localStorage.getItem(k as string)!)
        draft.text = `[Image #${number}]`
        draft.images[0].n = Number(number)
        draft.nextImage = Number(number) + 1
        localStorage.setItem(k as string, JSON.stringify(draft))
      }, [key, String(n)])
      await fresh.goto("/")
      await chat(fresh)
      await expect(input(fresh)).toHaveValue(`[Image #${n}]`)
      await expect(chips(fresh)).toHaveAttribute("data-state", "ready", { timeout: 15_000 })
      const a = await send(fresh)
      expect(a.content).toEqual([{ type: "text", text: "[Image #1]" }, { type: "image", data: picture.toString("base64"), mimeType: "image/png" }])
      await settled(fresh)
    } finally { await fresh.close() }
    await input(page).fill("")
  }
})

test("an image marker inside an edited paste token is an image, not the old paste", async ({ page }) => {
  await open(page)
  await paste(page, lines("private content"))
  await expect(page.getByTestId("paste-chip")).toHaveCount(1)
  await pick(page, [file("attack-token.png", png(110, 90))])
  const broken = "[Pasted text #1 · 11 [Image #1]lines]"
  await input(page).fill(broken)
  await expect(page.getByTestId("paste-chip")).toHaveCount(0)
  const a = await send(page)
  expect(contentText(a)).toBe(broken)
  expect(a.content?.filter((b) => b.type === "image")).toHaveLength(1)
})

test("model changes after an image is attached select the transport at send time", async ({ page }) => {
  await open(page)
  await pick(page, [file("attack-model.png", png(100, 90))])
  await choose(page, "Beta")
  await expect(page.getByTestId("composer-model-warning")).toContainText("Beta can't see images")
  await choose(page, "Alpha")
  await expect(page.getByTestId("composer-model-warning")).toHaveCount(0)
  const a = await send(page)
  expect(a.content?.filter((b) => b.type === "image")).toHaveLength(1)
  await settled(page)
  await pick(page, [file("attack-model2.png", png(110, 90))])
  await choose(page, "Beta")
  await expect(page.getByTestId("composer-model-warning")).toContainText("Beta can't see images")
  const b = await send(page)
  expect(b.content).toBeUndefined()
  expect(b.text).toMatch(/\[Image #1: [^\]]+\]/)
})

test("a restored draft sends inline with the same image bytes", async ({ page }) => {
  const picture = png(140, 100)
  await open(page)
  await input(page).fill("restored ")
  await pick(page, [file("attack-draft.png", picture)])
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), `herdr-web.draft.${address}`)).toContain('"id":')
  await page.reload()
  await chat(page)
  await expect(chips(page)).toHaveAttribute("data-state", "ready", { timeout: 15_000 })
  const a = await send(page)
  expect(a.content).toEqual([{ type: "text", text: "restored [Image #1]" }, { type: "image", data: picture.toString("base64"), mimeType: "image/png" }])
})

test("two inline sends while working show plain pending markers then session-backed chips", async ({ page }) => {
  await open(page)
  const raw = stand as unknown as RawStand
  const original = raw.act.bind(stand)
  const pending: { id: string; text: string; mode: "steer" | "followUp"; content: ContentBlock[] }[] = []
  // The stock stand-in has no queue. Simulate pi-live's state and later session entries, not actual delivery-mode selection.
  const publish = () => raw.send({ type: "state", ...raw.stateBody(), pending: pending.map(({ id, text, mode }) => ({ id, text, mode })) })
  raw.working = true
  raw.act = (action) => {
    if (action.op !== "send") return original(action)
    stand.actions.push(action)
    const content = action.content!
    pending.push({ id: `queue-${pending.length}`, text: contentText(action)!, mode: pending.length === 0 ? "steer" : "followUp", content })
    raw.result(action.reqId)
    publish()
  }
  try {
    publish()
    await expect(page.getByTestId("stop")).toBeVisible()
    await input(page).fill("first ")
    await pick(page, [file("attack-queue1.png", png(90, 80))])
    const first = await send(page)
    expect(first.content?.filter((b) => b.type === "image")).toHaveLength(1)
    await expect(page.getByTestId("pending-message")).toHaveCount(1)
    await expect(page.getByTestId("pending-message").first()).toContainText("first [Image #1]")
    await expect(page.getByTestId("pending-message").first().getByTestId("image-mark")).toHaveCount(0)
    await input(page).fill("second ")
    await pick(page, [file("attack-queue2.png", png(100, 80))])
    const second = await send(page)
    expect(second.content?.filter((b) => b.type === "image")).toHaveLength(1)
    await expect(page.getByTestId("pending-message")).toHaveCount(2)
    await expect(page.getByTestId("pending-message").nth(1)).toHaveAttribute("data-mode", "followUp")
    await expect(page.getByTestId("pending-message").nth(1).getByTestId("image-mark")).toHaveCount(0)
    const one = pending.shift()!
    appendUser(raw, "queue-taken-1", one.content)
    publish()
    await expect(page.getByTestId("pending-message")).toHaveCount(1)
    await expect(page.getByTestId("row-user").last().getByTestId("image-mark")).toHaveText("Image #1")
    const two = pending.shift()!
    appendUser(raw, "queue-taken-2", two.content)
    publish()
    await expect(page.getByTestId("pending-message")).toHaveCount(0)
    await expect(page.getByTestId("row-user").last().getByTestId("image-mark")).toHaveText("Image #1")
    await page.getByTestId("row-user").last().getByTestId("image-mark").click()
    await expect.poll(() => page.getByTestId("image-viewer-image").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(100)
  } finally { raw.act = original }
})

test("a restored image that expires before send gets a 409 and keeps the draft", async ({ page }) => {
  await open(page)
  const before = stored()
  await input(page).fill("expired draft ")
  await pick(page, [file("attack-expired.png", png(100, 80))])
  const name = stored().find((n) => !before.includes(n))!
  const image = path.join(imageDir(), name)
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), `herdr-web.draft.${address}`)).toContain(name)
  await page.reload()
  await chat(page)
  await expect(chips(page)).toHaveCount(1)
  await expect.poll(() => Date.now() - fs.statSync(image).mtimeMs, { timeout: 15_000 }).toBeGreaterThan(4100)
  try {
    await restartBackend(root(), { HERDR_WEB_IMAGE_TTL_HOURS: "0.001" })
    expect(fs.existsSync(image)).toBe(false)
    const response = page.waitForResponse((r) => r.url().includes("/api/chat/send") && r.request().method() === "POST")
    await page.getByTestId("send").click()
    expect((await response).status()).toBe(409)
    await expect(page.getByTestId("composer-error")).toHaveText("Image #1 has expired. Remove it and attach it again.")
    expect(await input(page).inputValue()).toContain("[Image #1]")
    expect(sends()).toHaveLength(0)
  } finally { await restartBackend(root()) }
})

test("hostile session image bytes are sniffed, not trusted from MIME or row id", async ({ page }) => {
  await open(page)
  const raw = stand as unknown as RawStand
  const row = "odd &?#% row"
  const picture = png(75, 55)
  const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(16)])
  appendUser(raw, row, [
    { type: "text", text: "[Image #1] [Image #2] [Image #3]" },
    { type: "image", mimeType: "text/html", data: picture.toString("base64") },
    { type: "image", mimeType: "image/png", data: Buffer.from("<html><script>alert(1)</script></html>").toString("base64") },
    { type: "image", mimeType: "image/png", data: heic.toString("base64") },
  ])
  await expect(page.getByTestId("row-user").last()).toContainText("Image #1")
  const url = `http://localhost:${BACKEND_PORT}/api/chat/${encodeURIComponent(address)}/rows/${encodeURIComponent(row)}/images/`
  const good = await page.request.get(url + "0")
  expect(good.status()).toBe(200)
  expect(good.headers()["content-type"]).toContain("image/png")
  expect(good.headers()["x-content-type-options"]).toBe("nosniff")
  expect(await good.body()).toEqual(picture)
  for (const index of ["1", "2", "3", "999999999999999999999999", "00", "-1", "1e0"]) {
    const response = await page.request.get(url + index)
    expect(response.status(), `index ${index}`).toBe(404)
  }
})

test("a path marker in a mixed session entry opens its path, not a different inline block", async ({ page }) => {
  await open(page)
  const before = stored()
  await pick(page, [file("attack-path.png", png(85, 70))])
  const name = stored().find((n) => !before.includes(n))!
  const pathOfImage = path.join(imageDir(), name)
  appendUser(stand as unknown as RawStand, "mixed-path-inline", [
    { type: "text", text: `[Image #1: ${pathOfImage}]` },
    { type: "image", mimeType: "image/png", data: png(155, 70).toString("base64") },
  ])
  const row = page.getByTestId("row-user").last()
  const mark = row.getByTestId("image-mark")
  await expect(mark).toHaveText("Image #1")
  await expect(row).toContainText("1 image attached")
  await mark.click()
  await expect.poll(() => page.getByTestId("image-viewer-image").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(85)
})

test("on a dark phone inline chips open the right image and survive reload", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })
  try {
    await context.grantPermissions(["clipboard-read", "clipboard-write"])
    const page = await context.newPage()
    await open(page, true)
    await pick(page, [file("attack-phone.png", png(155, 100))], true)
    await page.getByTestId("send").tap()
    await expect.poll(() => sends().length).toBe(1)
    await settled(page)
    await page.reload()
    await chat(page)
    const mark = page.getByTestId("row-user").last().getByTestId("image-mark")
    await expect(mark).toHaveText("Image #1")
    await mark.tap()
    await expect.poll(() => page.getByTestId("image-viewer-image").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(155)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  } finally { await context.close() }
})

test("three images together exceed the pre-check and leave the connection usable", async ({ page }) => {
  test.setTimeout(90_000)
  const before = stored()
  await open(page)
  await pick(page, [file("attack-large-a.png", noise(300, 300)), file("attack-large-b.png", noise(300, 300)), file("attack-large-c.png", noise(300, 300))])
  const added = stored().filter((n) => !before.includes(n))
  expect(added).toHaveLength(3)
  expect(added.reduce((sum, name) => sum + 4 * Math.ceil(fs.statSync(path.join(imageDir(), name)).size / 3), 0)).toBeGreaterThan(1024 * 1024)
  const a = await send(page)
  expect(a.content).toBeUndefined()
  for (const name of added) expect(a.text).toContain(name)
  expect(stand.overlong).toBe(0)
  await settled(page)
  await pick(page, [file("attack-after-precheck.png", png(80, 80))])
  expect((await send(page)).content?.filter((b) => b.type === "image")).toHaveLength(1)
  expect(stand.overlong).toBe(0)
})

test("the connection's full-line measure falls back when image bytes fit but text pushes it over", async ({ page }) => {
  test.setTimeout(90_000)
  await open(page)
  const before = stored()
  await pick(page, [file("attack-near-limit.png", noise(490, 490))])
  const name = stored().find((n) => !before.includes(n))!
  const bytes = fs.statSync(path.join(imageDir(), name)).size
  expect(4 * Math.ceil(bytes / 3)).toBeLessThan(1024 * 1024)
  await input(page).click()
  await page.keyboard.press("End")
  await paste(page, "x".repeat(99_000))
  const a = await send(page)
  expect(a.content).toBeUndefined()
  expect(a.text).toContain("x".repeat(99_000))
  expect(stand.overlong).toBe(0)
  await settled(page)
  await pick(page, [file("attack-after-limit.png", png(80, 80))])
  const next = await send(page)
  expect(next.content?.filter((b) => b.type === "image")).toHaveLength(1)
  expect(stand.overlong).toBe(0)
})
