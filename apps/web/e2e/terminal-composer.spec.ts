import fs from "node:fs"
import path from "node:path"
import { expect, test, type Page } from "@playwright/test"
import { PASSPHRASE } from "./global-setup"
import { addSpace, hc, liveDir, root } from "./scratch"
import { StandIn } from "./stand-in"

// The composer against the real backend and a scratch core, with a stand-in for pi-live that records every `send` it is asked for (DEV-44):
// what a Return key, a Cmd or Ctrl+Return and the Send button send, a long paste expanded in place, one edited in its sheet, one that was cut
// and pasted back, a paste that starts with /compact, and the 100,000-character limit. A phone's touch context (hasTouch and isMobile) too.
// No pi and no model. (Named so that it runs after shell.spec.ts, which expects the core's herdr-app doc at version 0: this spec adds a space.)

const osc = (state: string) => `printf '\\033]7501;state=${state}:app=pi\\007'`
const SHOTS = "/tmp/hw-shots"
const lines = (n: number, what = "log line") => Array.from({ length: n }, (_, i) => `${what} ${i + 1}`).join("\n")

test.use({ permissions: ["clipboard-read", "clipboard-write"] })
test.describe.configure({ mode: "serial" })

const started: string[] = []
let agent: StandIn
test.beforeAll(async () => {
  const folder = fs.mkdtempSync(path.join(root(), "composer-"))
  await addSpace({ id: "sp-composer", name: "composerspace", folder })
  await fs.promises.mkdir(SHOTS, { recursive: true })
  const address = (JSON.parse(hc("run", "--bg", "--name", "composer-agent", "--keep", "--no-parent", "--label", "herdr.space=sp-composer", "--label", "herdr.seen=0", "--", "sh", "-c", `${osc("idle")}; sleep 600`)) as { address: string }).address
  started.push(address)
  agent = await StandIn.connect({ liveDir: liveDir(), terminalId: address, dir: path.join(folder, "sessions"), stepMs: 60 })
})
test.afterAll(() => {
  agent?.close()
  for (const address of started) {
    try {
      hc("kill", address)
    } catch {
      // already ended
    }
  }
})

/** Every message the stand-in was asked to send, in order. */
const sent = () => agent.actions.flatMap((a) => (a.op === "send" ? [a.text] : []))
const input = (page: Page) => page.getByTestId("composer-input")

async function toChat(page: Page, opts: { theme?: "light" | "dark"; phone?: boolean } = {}) {
  await page.addInitScript((t) => localStorage.setItem("herdr-web.theme", t), opts.theme ?? "dark")
  if (!opts.phone) await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/login")
  await page.getByLabel("Passphrase").fill(PASSPHRASE)
  await page.getByRole("button", { name: "Sign in" }).click()
  await page.getByTestId("space-row").filter({ hasText: "composerspace" }).click()
  // The shell is not laid out for a phone yet; the sidebar steps aside so that the chat has the width.
  if (opts.phone) await page.getByRole("button", { name: "Collapse sidebar" }).tap()
  await expect(page.getByTestId("view-toggle")).toBeVisible({ timeout: 10_000 })
  await page.getByTestId("view-chat").click()
  await expect(page.getByTestId("composer")).toBeVisible({ timeout: 10_000 })
  await expect(input(page)).toBeEnabled()
}

/** A real paste: the text goes to the clipboard and the page gets the key, as a person would. */
async function paste(page: Page, text: string) {
  await page.evaluate((t) => navigator.clipboard.writeText(t), text)
  await page.keyboard.press("ControlOrMeta+V")
}

/** The message went: the box is empty again and the turn it started has played out, so the next send is one of its own. */
async function settled(page: Page) {
  await expect(input(page)).toHaveValue("")
  await agent.idle()
  await expect(page.getByTestId("stop")).toHaveCount(0, { timeout: 15_000 })
}

test("Return sends what was typed, line breaks and all, and the setting in the sidebar changes that", async ({ page }) => {
  await toChat(page)
  const before = sent().length
  expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(false)
  await expect(input(page)).toHaveAttribute("enterkeyhint", "send")

  await input(page).click()
  await page.keyboard.type("hello")
  await page.keyboard.press("Shift+Enter")
  await page.keyboard.type("world")
  expect(sent().slice(before)).toEqual([])
  await page.keyboard.press("Enter")
  await expect.poll(() => sent().slice(before), { timeout: 5000 }).toEqual(["hello\nworld"])
  await settled(page)

  // The setting: Return adds a line, and Cmd or Ctrl+Return sends.
  await page.getByTestId("return-key").click()
  await page.locator("[data-testid=return-key-option][data-value=newline]").click()
  await expect(input(page)).toHaveAttribute("enterkeyhint", "enter")
  await input(page).click()
  await page.keyboard.type("first")
  await page.keyboard.press("Enter")
  await page.keyboard.type("second")
  expect(sent().slice(before)).toEqual(["hello\nworld"])
  await page.keyboard.press("ControlOrMeta+Enter")
  await expect.poll(() => sent().slice(before), { timeout: 5000 }).toEqual(["hello\nworld", "first\nsecond"])
  await settled(page)
})

test("a long paste is a chip while it is written and the whole text when it is sent; one edited in its sheet goes as edited; the numbering starts again", async ({ page }) => {
  await toChat(page)
  const before = sent().length
  const chips = page.getByTestId("paste-chip-open")

  await input(page).click()
  await paste(page, lines(42))
  await page.keyboard.type(" and summarize the failures")
  await expect(chips).toHaveText(["Pasted text #1 · 42 lines"])
  await expect(input(page)).toHaveValue("[Pasted text #1 · 42 lines] and summarize the failures")
  await page.keyboard.press("Enter")
  await expect.poll(() => sent().slice(before), { timeout: 5000 }).toEqual([`${lines(42)} and summarize the failures`])
  await expect(chips).toHaveCount(0)
  await settled(page)

  // Numbering starts at 1 again; two pastes in one message go in the order of their tokens, with the typed text between; one was edited.
  const second = lines(15, "stack frame")
  await paste(page, lines(11))
  await expect(chips).toHaveText(["Pasted text #1 · 11 lines"])
  await page.keyboard.press("Shift+Enter")
  await page.keyboard.type("--")
  await page.keyboard.press("Shift+Enter")
  await paste(page, second)
  await expect(chips).toHaveText(["Pasted text #1 · 11 lines", "Pasted text #2 · 15 lines"])
  await chips.nth(1).click()
  await page.getByTestId("paste-sheet-text").fill(lines(12, "edited"))
  await page.getByTestId("paste-save").click()
  await expect(chips.nth(1)).toHaveText("Pasted text #2 · 12 lines")
  await input(page).click()
  await page.keyboard.press("ControlOrMeta+Enter")
  await expect.poll(() => sent().slice(before + 1), { timeout: 5000 }).toEqual([`${lines(11)}\n--\n${lines(12, "edited")}`])
  await settled(page)
})

test("a token that is cut and pasted somewhere else is the same paste, and it is sent in full", async ({ page }) => {
  await toChat(page)
  const before = sent().length
  const token = "[Pasted text #1 · 11 lines]"
  await input(page).click()
  await paste(page, lines(11))
  await page.keyboard.type(" tail")
  await input(page).evaluate((el: HTMLTextAreaElement, n) => el.setSelectionRange(0, n), token.length)
  await page.keyboard.press("ControlOrMeta+X")
  await expect(input(page)).toHaveValue(" tail")
  await expect(page.getByTestId("paste-chip")).toHaveCount(0)
  await page.keyboard.press("End")
  await page.keyboard.press("ControlOrMeta+V")
  await expect(input(page)).toHaveValue(` tail${token}`)
  await expect(page.getByTestId("paste-chip-open")).toHaveText(["Pasted text #1 · 11 lines"])
  await page.keyboard.press("Enter")
  await expect.poll(() => sent().slice(before), { timeout: 5000 }).toEqual([`tail${lines(11)}`])
  await settled(page)
})

test("a paste that starts with /compact is the command, as if it had been typed", async ({ page }) => {
  await toChat(page)
  const before = agent.actions.length
  const body = `keep the plan\n${lines(11)}`
  await input(page).click()
  await paste(page, `/compact ${body}`)
  await expect(input(page)).toHaveValue("[Pasted text #1 · 12 lines]")
  await page.keyboard.press("Enter")
  await expect.poll(() => agent.actions.length, { timeout: 5000 }).toBe(before + 1)
  expect(agent.actions.slice(before)).toMatchObject([{ op: "compact", instructions: body }])
  await expect(input(page)).toHaveValue("")
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test("Return adds a line, Send sends; a paste is a chip that opens a sheet over the page, and the edit is what is sent", async ({ page }) => {
    await toChat(page, { phone: true })
    const before = sent().length
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true)
    await expect(input(page)).toHaveAttribute("enterkeyhint", "enter")

    await input(page).tap()
    await page.keyboard.type("alpha")
    await page.keyboard.press("Enter")
    await page.keyboard.type("beta")
    expect(sent().slice(before)).toEqual([])
    await page.getByTestId("send").tap()
    await expect.poll(() => sent().slice(before), { timeout: 5000 }).toEqual(["alpha\nbeta"])
    await settled(page)

    await input(page).tap()
    await paste(page, lines(20))
    await page.keyboard.type(" is the log")
    await expect(page.getByTestId("paste-chip-open")).toHaveText(["Pasted text #1 · 20 lines"])
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.screenshot({ path: `${SHOTS}/dev44-stand-in-chip-dark-390.png` })
    await page.getByTestId("paste-chip-open").tap()
    await expect(page.getByTestId("paste-sheet")).toBeVisible()
    await page.getByTestId("paste-sheet-text").fill("only the part that matters")
    await page.getByTestId("paste-save").tap()
    await expect(page.getByTestId("paste-sheet")).toHaveCount(0)
    await expect(page.getByTestId("paste-chip-open")).toHaveText(["Pasted text #1 · 26 chars"])
    await page.getByTestId("send").tap()
    await expect.poll(() => sent().slice(before + 1), { timeout: 5000 }).toEqual(["only the part that matters is the log"])
    await settled(page)
  })
})

test("a message of more than 100,000 characters is not sent, and says so; the longest one that fits is sent", async ({ page }) => {
  await toChat(page)
  const before = sent().length
  const fits = "word ".repeat(19_999) + "words" // 100,000 characters
  await input(page).click()
  await paste(page, fits + "s")
  await expect(page.getByTestId("paste-chip-open")).toHaveText(["Pasted text #1 · 100,001 chars"])
  await page.keyboard.press("Enter")
  await expect(page.getByTestId("composer-error")).toHaveText("This message is 100,001 characters. The most is 100,000.")
  expect(sent().slice(before)).toEqual([])
  await expect(page.getByTestId("paste-chip")).toHaveCount(1) // the draft is as it was

  // Taking the paste out clears the sentence; the next paste is the longest that is allowed.
  await page.getByRole("button", { name: "Remove Pasted text #1 · 100,001 chars" }).click()
  await expect(page.getByTestId("composer-error")).toHaveCount(0)
  await expect(input(page)).toHaveValue("")
  await input(page).click()
  await paste(page, fits)
  await page.keyboard.press("Enter")
  await expect.poll(() => sent().slice(before).map((t) => t?.length), { timeout: 10_000 }).toEqual([100_000])
  expect(sent()[before]).toBe(fits)
  await expect(page.getByTestId("composer-error")).toHaveCount(0)
  await settled(page)
})
