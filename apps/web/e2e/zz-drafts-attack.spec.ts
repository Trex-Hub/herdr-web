import fs from "node:fs"
import path from "node:path"
import { expect, test, type Page } from "@playwright/test"
import { scratchEnv } from "../../../scripts/scratch-env.mjs"
import { PASSPHRASE, restartBackend } from "./global-setup"
import { file, png } from "./images"
import { addSpace, hc, liveDir, root } from "./scratch"
import { StandIn, type Action } from "./stand-in"

// DEV-46 adversarial browser checks: a fresh scratch terminal per test, no real pi.
const input = (page: Page) => page.getByTestId("composer-input")
const payload = Array.from({ length: 11 }, (_, i) => `private line ${i + 1}`).join("\n")
let stand: StandIn
let address: string
let spaceName: string
let held: Action[]

const sends = () => stand.actions.filter((a): a is Extract<Action, { op: "send" }> => a.op === "send")
const key = () => `herdr-web.draft.${address}`
const stored = (page: Page) => page.evaluate((k) => {
  const value = localStorage.getItem(k)
  return value === null ? null : JSON.parse(value)
}, key())
const saved = (page: Page, predicate: (draft: any) => boolean) => expect.poll(async () => predicate(await stored(page)), { timeout: 8000 }).toBe(true)

async function open(page: Page, phone = false) {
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
async function paste(page: Page, text: string) {
  await page.evaluate((value) => navigator.clipboard.writeText(value), text)
  await page.keyboard.press("ControlOrMeta+V")
}
function holdSends() {
  const raw = stand as unknown as { act: (a: Action) => void; result: (id: Action["reqId"]) => void }
  const act = raw.act.bind(stand)
  raw.act = (a) => {
    if (a.op !== "send") return act(a)
    held.push(a)
    stand.actions.push(a)
  }
  return () => { for (const a of held.splice(0)) raw.result(a.reqId); raw.act = act }
}

test.beforeEach(async ({ context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  held = []
  const folder = fs.mkdtempSync(path.join(root(), "draft-attack-"))
  spaceName = path.basename(folder).toLowerCase()
  const space = `sp-${spaceName}`
  await addSpace({ id: space, name: spaceName, folder })
  address = (JSON.parse(hc("run", "--bg", "--name", spaceName, "--keep", "--no-parent", "--label", `herdr.space=${space}`, "--", "sh", "-c", "printf '\\033]7501;state=idle:app=pi\\007'; sleep 600")) as { address: string }).address
  stand = await StandIn.connect({ liveDir: liveDir(), terminalId: address, dir: path.join(folder, "sessions"), stepMs: 60 })
})
test.afterEach(() => {
  stand?.close()
  if (address) { try { hc("kill", address) } catch { /* already ended */ } }
})

test("on a phone a focused box refuses input and duplicate sends while an answer waits", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })
  const release = holdSends()
  try {
    await context.grantPermissions(["clipboard-read", "clipboard-write"])
    const page = await context.newPage()
    await open(page, true)
    await input(page).tap()
    await page.keyboard.type("phone message")
    await expect(input(page)).toBeFocused()
    await page.getByTestId("send").tap()
    await expect.poll(() => held.length).toBe(1)
    await expect(input(page)).toHaveAttribute("readonly", "")
    await input(page).tap()
    await page.keyboard.type(" unwanted")
    await page.keyboard.press("ControlOrMeta+Enter")
    await page.keyboard.press("ControlOrMeta+Enter")
    await expect(page.getByTestId("send")).toBeDisabled()
    await expect(input(page)).toHaveValue("phone message")
    expect(sends().map((a) => a.text)).toEqual(["phone message"])
    release()
    await expect(input(page)).toHaveValue("")
    await expect(input(page)).toBeEditable()
    await page.reload()
    await chat(page)
    await expect(input(page)).toHaveValue("")
  } finally { release(); await context.close() }
})

test("a paste sheet keeps its edit and does not send on the shortcut", async ({ page }) => {
  await open(page)
  await input(page).click()
  await paste(page, payload)
  await page.getByTestId("paste-chip-open").click()
  await page.getByTestId("paste-sheet-text").fill(`${payload}\nlast edit`)
  await page.keyboard.press("ControlOrMeta+Enter")
  await expect(page.getByTestId("paste-sheet")).toBeVisible()
  expect(sends()).toHaveLength(0)
  await page.getByTestId("paste-save").click()
  await saved(page, (d) => d?.pastes[0]?.text === `${payload}\nlast edit`)
  await page.reload()
  await chat(page)
  const release = holdSends()
  try {
    await input(page).press("Enter")
    await expect.poll(() => sends().map((a) => a.text)).toEqual([`${payload}\nlast edit`])
    await expect(page.getByTestId("paste-chip-open")).toBeDisabled()
    await expect(page.getByTestId("paste-chip-remove")).toBeDisabled()
    release()
    await expect(page.getByTestId("paste-chip")).toHaveCount(0)
  } finally { release() }
})

test("a reload cuts off a held send without a late failure restoring its draft", async ({ page }) => {
  const release = holdSends()
  try {
    await open(page)
    await input(page).fill("do not resurrect")
    await saved(page, (d) => d?.text === "do not resurrect")
    await input(page).press("Enter")
    await expect.poll(() => held.length).toBe(1)
    await saved(page, (d) => d === null)
    await page.reload()
    await chat(page)
    await expect(input(page)).toHaveValue("")
    release()
    await page.waitForTimeout(1000) // past the delayed write and any aborted request callback
    expect(await stored(page)).toBeNull()
    await page.reload()
    await chat(page)
    await expect(input(page)).toHaveValue("")
    expect(sends().map((a) => a.text)).toEqual(["do not resurrect"])
  } finally { release() }
})

test("two tabs retain their own in-memory draft; the last save wins on reload", async ({ page, context }) => {
  await open(page)
  await input(page).fill("first tab")
  await saved(page, (d) => d?.text === "first tab")
  const other = await context.newPage()
  try {
    await other.goto("/")
    await chat(other)
    await expect(input(other)).toHaveValue("first tab")
    await input(other).fill("second tab")
    await saved(other, (d) => d?.text === "second tab")
    await expect(input(page)).toHaveValue("first tab")
    await input(page).fill("first tab wins")
    await saved(page, (d) => d?.text === "first tab wins")
    await expect(input(other)).toHaveValue("second tab")
    // Reload the last writer: the other tab remains open without a pagehide write.
    await page.reload()
    await chat(page)
    await expect(input(page)).toHaveValue("first tab wins")
  } finally { await other.close() }
})

test("sending one tab's draft does not delete an already saved draft in another tab", async ({ page, context }) => {
  const release = holdSends()
  let other: Page | undefined
  try {
    await open(page)
    await input(page).fill("first message")
    await saved(page, (d) => d?.text === "first message")
    other = await context.newPage()
    await other.goto("/")
    await chat(other)
    await input(other).fill("second tab unsent")
    await saved(other, (d) => d?.text === "second tab unsent")
    await input(page).press("Enter")
    await expect.poll(() => held.length).toBe(1)
    expect((await stored(other))?.text).toBe("second tab unsent")
    release()
    await expect(input(page)).toHaveValue("")
    expect((await stored(other))?.text).toBe("second tab unsent")
  } finally { release(); await other?.close() }
})

test("a second tab's later save survives the first tab's held send", async ({ page, context }) => {
  const release = holdSends()
  let other: Page | undefined
  try {
    await open(page)
    await input(page).fill("first message")
    await saved(page, (d) => d?.text === "first message")
    other = await context.newPage()
    await other.goto("/")
    await chat(other)
    await expect(input(other)).toHaveValue("first message")
    await input(page).press("Enter")
    await expect.poll(() => held.length).toBe(1)
    await saved(page, (d) => d === null)
    await input(other).fill("second tab unsent")
    await saved(other, (d) => d?.text === "second tab unsent")
    release()
    await expect(input(page)).toHaveValue("")
    expect((await stored(other))?.text).toBe("second tab unsent")
    // Reload the first tab, leaving the second open, to observe the shared stored copy.
    await page.reload()
    await chat(page)
    await expect(input(page)).toHaveValue("second tab unsent")
  } finally { release(); await other?.close() }
})

test("a failed send restores the draft after the delayed save", async ({ page }) => {
  await open(page)
  await input(page).fill("retry after failure")
  await saved(page, (d) => d?.text === "retry after failure")
  await page.route("**/api/chat/send", (route) => route.abort("failed"))
  await input(page).press("Enter")
  await expect(page.getByTestId("composer-error")).toBeVisible()
  await expect(input(page)).toBeEditable()
  await expect(input(page)).toHaveValue("retry after failure")
  await saved(page, (d) => d?.text === "retry after failure")
  await page.unroute("**/api/chat/send")
  await page.reload()
  await chat(page)
  await expect(input(page)).toHaveValue("retry after failure")
  await input(page).press("Enter")
  await expect.poll(() => sends().map((a) => a.text)).toEqual(["retry after failure"])
})

test("an expired image is refused even before its thumbnail reports 404", async ({ page }) => {
  await open(page)
  await input(page).fill("describe ")
  const chooser = page.waitForEvent("filechooser")
  await page.getByTestId("attach").click()
  await (await chooser).setFiles(file("expiring.png", png(100, 100)))
  await expect(page.getByTestId("image-chip")).toHaveAttribute("data-state", "ready", { timeout: 15_000 })
  await saved(page, (d) => Boolean(d?.images[0]?.id))
  const image = path.join(scratchEnv(root()).HERDR_WEB_IMAGE_DIR!, (await stored(page)).images[0].id)
  await expect.poll(() => Date.now() - fs.statSync(image).mtimeMs, { timeout: 15_000 }).toBeGreaterThan(4100)
  try {
    await restartBackend(root(), { HERDR_WEB_IMAGE_TTL_HOURS: "0.001" })
    expect(fs.existsSync(image)).toBe(false)
    await page.route("**/api/images/*", (route) => {
      if (route.request().method() === "GET") return // hold the thumbnail's 404
      return route.continue()
    })
    await page.reload()
    await chat(page)
    await page.getByTestId("send").click()
    await expect(page.getByTestId("composer-error")).toHaveText("Image #1 has expired. Remove it and attach it again.")
    expect(await input(page).inputValue()).toContain("[Image #1]")
    expect(sends()).toHaveLength(0)
    await saved(page, (d) => d?.images.length === 1)
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" })
    await restartBackend(root())
  }
})

test("removed paste and image markers cannot restore their private contents after reload", async ({ page }) => {
  await open(page)
  await input(page).click()
  await paste(page, payload)
  const chooser = page.waitForEvent("filechooser")
  await page.getByTestId("attach").click()
  await (await chooser).setFiles(file("private.png", png(100, 100)))
  await expect(page.getByTestId("image-chip")).toHaveAttribute("data-state", "ready", { timeout: 15_000 })
  await saved(page, (d) => d?.pastes.length === 1 && d.images.length === 1 && Boolean(d.images[0].id))
  await input(page).fill("ordinary text") // edits both markers out, rather than emptying the box
  await saved(page, (d) => d?.text === "ordinary text" && d.pastes.length === 0 && d.images.length === 0)
  await page.reload()
  await chat(page)
  await expect(input(page)).toHaveValue("ordinary text")
  await expect(page.getByTestId("paste-chip")).toHaveCount(0)
  await expect(page.getByTestId("image-chip")).toHaveCount(0)
  await input(page).fill("ordinary text [Pasted text #1 · 11 lines] [Image #1]")
  await expect(page.getByTestId("paste-chip")).toHaveCount(0)
  await expect(page.getByTestId("image-chip")).toHaveCount(0)
  await input(page).press("Enter")
  await expect.poll(() => sends().map((a) => a.text)).toEqual(["ordinary text [Pasted text #1 · 11 lines] [Image #1]"])
})
