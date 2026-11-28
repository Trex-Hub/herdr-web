import fs from "node:fs"
import path from "node:path"
import { expect, test, type Page } from "@playwright/test"
import { PASSPHRASE } from "./global-setup"
import { addSpace, hc, liveDir, root } from "./scratch"
import { StandIn, type Action } from "./stand-in"

// DEV-44 adversarial checks against a scratch core and stand-in. Do not use test.use here: attack specs must stay last.
const input = (page: Page) => page.getByTestId("composer-input")
const payload = Array.from({ length: 11 }, (_, i) => `secret line ${i + 1}`).join("\n")
let stand: StandIn
let address: string
let held: Action | undefined
let spaceName: string

async function paste(page: Page, text: string) {
  await page.evaluate((value) => navigator.clipboard.writeText(value), text)
  await page.keyboard.press("ControlOrMeta+V")
}

async function open(page: Page) {
  await page.goto("/login")
  await page.getByLabel("Passphrase").fill(PASSPHRASE)
  await page.getByRole("button", { name: "Sign in" }).click()
  await page.getByTestId("space-row").filter({ hasText: spaceName }).click()
  await page.getByTestId("view-chat").click()
  await expect(input(page)).toBeEnabled()
}

// Hold the pi-live reply, not the page or network, so edits and navigation happen before a successful send completes.
function holdSend() {
  const raw = stand as any
  const act = raw.act.bind(stand)
  raw.act = (action: Action) => {
    if (action.op !== "send") return act(action)
    held = action
    stand.actions.push(action)
  }
}

function releaseSend() {
  if (!held) throw new Error("no send held")
  ;(stand as any).result(held.reqId)
  held = undefined
}

test.beforeEach(async ({ context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  held = undefined
  const folder = fs.mkdtempSync(path.join(root(), "composer-attack-"))
  spaceName = path.basename(folder).toLowerCase()
  const space = `sp-${spaceName}`
  await addSpace({ id: space, name: spaceName, folder })
  address = (JSON.parse(hc("run", "--bg", "--name", spaceName, "--keep", "--no-parent", "--label", `herdr.space=${space}`, "--", "sh", "-c", "printf '\\033]7501;state=idle:app=pi\\007'; sleep 600")) as { address: string }).address
  stand = await StandIn.connect({ liveDir: liveDir(), terminalId: address, dir: path.join(folder, "sessions"), stepMs: 60 })
})

test.afterEach(() => {
  stand?.close()
  if (address) {
    try { hc("kill", address) } catch { /* already ended */ }
  }
})

test("removing a chip cannot silently send its paste via a duplicate token", async ({ page }) => {
  await open(page)
  await input(page).click()
  await paste(page, payload)
  const token = "[Pasted text #1 · 11 lines]"
  await expect(input(page)).toHaveValue(token)
  await page.keyboard.type(" separator ")
  await paste(page, token)
  await expect(input(page)).toHaveValue(`${token} separator ${token}`)
  await page.getByTestId("paste-chip-remove").click()
  const chipsAfterRemove = await page.getByTestId("paste-chip").count()
  await input(page).press("Enter")
  await expect.poll(() => stand.actions.filter((a) => a.op === "send").length).toBe(1)
  const sent = stand.actions.find((a) => a.op === "send")
  expect(sent?.op === "send" && sent.text).toBe("separator")
  expect(chipsAfterRemove).toBe(0)
})

test("a long paste at the message boundary reaches pi with its whitespace intact", async ({ page }) => {
  await open(page)
  const text = `  ${payload}\n\n  `
  await input(page).click()
  await paste(page, text)
  await expect(page.getByTestId("paste-chip")).toHaveCount(1)
  await input(page).press("Enter")
  await expect.poll(() => stand.actions.filter((a) => a.op === "send").length).toBe(1)
  const sent = stand.actions.find((a) => a.op === "send")
  expect(sent?.op === "send" && sent.text).toBe(text)
})

// DEV-46: the box takes nothing while a send waits, so nothing typed or pasted in that time is half-taken, and success clears it.
test("while a send waits the box takes nothing, and after its success it is empty and takes input again", async ({ page }) => {
  await open(page)
  holdSend()
  await input(page).fill("first")
  await input(page).press("Enter")
  await expect.poll(() => held?.op).toBe("send")
  await input(page).press("End")
  await page.keyboard.type(" second ")
  await paste(page, payload)
  await expect(input(page)).toHaveValue("first")
  await expect(page.getByTestId("paste-chip")).toHaveCount(0)
  await expect(page.getByTestId("send")).toBeDisabled()
  const response = page.waitForResponse((r) => r.url().includes("/api/chat/send") && r.request().method() === "POST")
  releaseSend()
  expect((await response).ok()).toBe(true)
  await expect(input(page)).toHaveValue("")
  await expect(input(page)).toBeEditable()
  await input(page).click()
  await page.keyboard.type("second")
  await expect(input(page)).toHaveValue("second")
})

test("a send that succeeds after switching to the terminal does not restore the sent draft", async ({ page }) => {
  await open(page)
  holdSend()
  await input(page).fill("first ")
  await input(page).press("End")
  await paste(page, payload)
  await input(page).press("Enter")
  await expect.poll(() => held?.op).toBe("send")
  expect(held?.op === "send" && held.text).toBe(`first ${payload}`)
  await page.getByTestId("view-terminal").click()
  await expect(page.getByTestId("composer")).toHaveCount(0)
  const response = page.waitForResponse((r) => r.url().includes("/api/chat/send") && r.request().method() === "POST")
  releaseSend()
  expect((await response).ok()).toBe(true)
  await page.getByTestId("view-chat").click()
  await expect(input(page)).toHaveValue("")
  await expect(page.getByTestId("paste-chip")).toHaveCount(0)
})
