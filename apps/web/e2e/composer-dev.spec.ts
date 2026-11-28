// The composer on fixtures (/dev/chat, no core): the Return key and its setting, in a touch context (a phone: hasTouch and isMobile, so
// `(pointer: coarse)` matches) and in a desktop one; and a long paste as a chip, the sheet that edits it, light and dark at 1440 and 390 px,
// with screenshots (/tmp/hw-shots/dev44-*). What reaches pi, and a paste expanded on send, are checked against the stand-in in
// terminal-composer.spec.ts; here the check is the user's line in the thread.
import fs from "node:fs"
import { expect, test, type Page } from "@playwright/test"

const SHOTS = "/tmp/hw-shots"
test.use({ trace: "off", permissions: ["clipboard-read", "clipboard-write"] })
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }))

const input = (page: Page) => page.getByTestId("composer-input")
const lines = (n: number, what = "log line") => Array.from({ length: n }, (_, i) => `${what} ${i + 1}`).join("\n")

async function open(page: Page, opts: { theme?: "light" | "dark"; width: number; height?: number; scenario?: string }) {
  await page.addInitScript((t) => localStorage.setItem("herdr-web.theme", t), opts.theme ?? "dark")
  await page.setViewportSize({ width: opts.width, height: opts.height ?? 900 })
  await page.goto("/dev/chat")
  await page.getByTestId("dev-chat").waitFor()
  await page.getByTestId(`scenario-${opts.scenario ?? "empty"}`).click()
  await expect(page.getByTestId("dev-chat")).toHaveAttribute("data-scenario", opts.scenario ?? "empty")
  await expect(input(page)).toBeVisible()
}

/** A real paste: the text goes to the clipboard and the page gets the key, as a person would. */
async function paste(page: Page, text: string) {
  await page.evaluate((t) => navigator.clipboard.writeText(t), text)
  await page.keyboard.press("ControlOrMeta+V")
}

const users = (page: Page) => page.getByTestId("row-user")
const lastUser = (page: Page) => users(page).last().evaluate((el) => el.textContent)
/** The turn that a send starts plays out, so the next send is a message of its own and not one held for later. */
async function turnEnded(page: Page) {
  await expect(page.getByTestId("stop")).toHaveCount(0, { timeout: 15_000 })
}
const coarse = (page: Page) => page.evaluate(() => matchMedia("(pointer: coarse)").matches)
const hint = (page: Page) => input(page).getAttribute("enterkeyhint")
const stored = (page: Page) => page.evaluate(() => localStorage.getItem("herdr-web.returnKey"))

async function choose(page: Page, value: "automatic" | "send" | "newline") {
  await page.getByTestId("return-key").click()
  await page.locator(`[data-testid=return-key-option][data-value=${value}]`).click()
  await expect(page.getByTestId("return-key-option")).toHaveCount(0)
}

test.describe("the Return key on a desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test("Automatic: Return sends, Shift+Enter adds a line, nothing sends from an empty box", async ({ page }) => {
    await open(page, { width: 1440 })
    expect(await coarse(page)).toBe(false)
    expect(await hint(page)).toBe("send")
    expect(await stored(page)).toBeNull()

    await input(page).click()
    await page.keyboard.press("Enter")
    await page.keyboard.type("one")
    await page.keyboard.press("Shift+Enter")
    await page.keyboard.type("two")
    expect(await input(page).inputValue()).toBe("one\ntwo")
    await expect(users(page)).toHaveCount(0)

    await page.keyboard.press("Enter")
    await expect(users(page)).toHaveCount(1)
    expect(await lastUser(page)).toBe("one\ntwo")
    expect(await input(page).inputValue()).toBe("")
    await turnEnded(page)

    // Cmd or Ctrl with Return sends in every mode.
    await page.keyboard.type("with a modifier")
    await page.keyboard.press("ControlOrMeta+Enter")
    await expect(users(page)).toHaveCount(2)
    expect(await lastUser(page)).toBe("with a modifier")
  })

  test("the menu has three choices and the choice stays after a reload: Return adds a line, Cmd or Ctrl+Return sends", async ({ page }) => {
    await open(page, { width: 1440 })
    await page.getByTestId("return-key").click()
    await expect(page.getByTestId("return-key-option")).toHaveText(["Automatic", "Return sends", "Return adds a line"])
    await expect(page.locator("[data-testid=return-key-option][data-value=automatic]")).toHaveAttribute("aria-checked", "true")
    await page.screenshot({ path: `${SHOTS}/dev44-return-menu-dark-1440.png` })
    await page.locator("[data-testid=return-key-option][data-value=newline]").click()
    expect(await stored(page)).toBe("newline")
    expect(await hint(page)).toBe("enter")

    await page.reload()
    await page.getByTestId("dev-chat").waitFor()
    await page.getByTestId("scenario-empty").click()
    expect(await hint(page)).toBe("enter")
    await page.getByTestId("return-key").click()
    await expect(page.locator("[data-testid=return-key-option][data-value=newline]")).toHaveAttribute("aria-checked", "true")
    await page.keyboard.press("Escape")

    await input(page).click()
    await page.keyboard.type("first")
    await page.keyboard.press("Enter")
    await page.keyboard.type("second")
    await page.keyboard.press("Shift+Enter")
    await page.keyboard.type("third")
    expect(await input(page).inputValue()).toBe("first\nsecond\nthird")
    await expect(users(page)).toHaveCount(0)
    await page.keyboard.press("ControlOrMeta+Enter")
    await expect(users(page)).toHaveCount(1)
    expect(await lastUser(page)).toBe("first\nsecond\nthird")
  })

  test("a key that is part of composing text is never a send", async ({ page }) => {
    await open(page, { width: 1440 })
    await input(page).click()
    await page.keyboard.type("にほん")
    // What an input method sends while it is still choosing: a Return with isComposing set, and one with keyCode 229.
    const prevented = await input(page).evaluate((el) => {
      const press = (init: KeyboardEventInit & { keyCode?: number }) => {
        const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init })
        el.dispatchEvent(e)
        return e.defaultPrevented
      }
      return [press({ isComposing: true }), press({ keyCode: 229 }), press({ isComposing: true, ctrlKey: true })]
    })
    expect(prevented).toEqual([false, false, false])
    await expect(users(page)).toHaveCount(0)
    expect(await input(page).inputValue()).toBe("にほん")
    await page.keyboard.press("Enter")
    await expect(users(page)).toHaveCount(1)
  })

  test("Return sends wherever the caret is in the text", async ({ page }) => {
    await open(page, { width: 1440 })
    await choose(page, "send")
    expect(await hint(page)).toBe("send")
    await input(page).click()
    await page.keyboard.type("hello world")
    await page.keyboard.press("Home")
    await page.keyboard.press("Enter")
    await expect(users(page)).toHaveCount(1)
    expect(await lastUser(page)).toBe("hello world")
  })
})

test.describe("the Return key on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test("Automatic: Return adds a line, the Send button and Cmd or Ctrl+Return send, and the setting can make Return send", async ({ page }) => {
    await open(page, { width: 390, height: 844 })
    expect(await coarse(page)).toBe(true)
    expect(await hint(page)).toBe("enter")

    await input(page).tap()
    await page.keyboard.type("one")
    await page.keyboard.press("Enter")
    await page.keyboard.type("two")
    expect(await input(page).inputValue()).toBe("one\ntwo")
    await expect(users(page)).toHaveCount(0)
    await page.getByTestId("send").tap()
    await expect(users(page)).toHaveCount(1)
    expect(await lastUser(page)).toBe("one\ntwo")
    await turnEnded(page)

    await input(page).tap()
    await page.keyboard.type("by keys")
    await page.keyboard.press("ControlOrMeta+Enter")
    await expect(users(page)).toHaveCount(2)
    expect(await lastUser(page)).toBe("by keys")
    await turnEnded(page)

    // Return sends, chosen from the menu with a tap.
    await page.getByTestId("return-key").tap()
    await page.locator("[data-testid=return-key-option][data-value=send]").tap()
    await expect(page.getByTestId("return-key-option")).toHaveCount(0)
    expect(await stored(page)).toBe("send")
    expect(await hint(page)).toBe("send")
    await input(page).tap()
    await page.keyboard.type("now Return sends")
    await page.keyboard.press("Enter")
    await expect(users(page)).toHaveCount(3)
    expect(await lastUser(page)).toBe("now Return sends")
    await turnEnded(page)

    // Shift+Return still adds a line when Return sends.
    await page.keyboard.type("a")
    await page.keyboard.press("Shift+Enter")
    await page.keyboard.type("b")
    expect(await input(page).inputValue()).toBe("a\nb")
  })
})

const shots: Array<[string, number, "light" | "dark"]> = [
  ["dark-1440", 1440, "dark"],
  ["light-1440", 1440, "light"],
  ["dark-390", 390, "dark"],
  ["light-390", 390, "light"],
]

for (const [name, width, theme] of shots) {
  test.describe(`long paste, ${name}`, () => {
    const phone = width < 640
    test.use(phone ? { viewport: { width, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width, height: 900 } })

    test("pastes become chips, the sheet opens from a chip, and Save, Cancel and Esc do what they say", async ({ page }) => {
      await open(page, { theme, width, height: phone ? 844 : 900, scenario: "every" })
      expect(await coarse(page)).toBe(phone)
      const chips = page.getByTestId("paste-chip")
      const open1 = page.getByTestId("paste-chip-open")
      const sheet = page.getByTestId("paste-sheet")
      const tap = (l: ReturnType<Page["getByTestId"]>) => (phone ? l.tap() : l.click())

      // Shorter than the line: typed or pasted, short text is text.
      await tap(input(page))
      await paste(page, lines(3))
      await expect(chips).toHaveCount(0)
      expect(await input(page).inputValue()).toBe(lines(3))
      await page.keyboard.press("ControlOrMeta+A")
      await page.keyboard.press("Backspace")

      // Past ten lines, or 2,000 characters: a token in the text and a chip above it, numbered from 1.
      await paste(page, lines(42))
      expect(await input(page).inputValue()).toBe("[Pasted text #1 · 42 lines]")
      await page.keyboard.type(" and now explain the failures. ")
      await paste(page, "word ".repeat(683) + "end")
      await page.keyboard.type(" Also: ")
      await paste(page, lines(12, "stack frame"))
      await expect(chips).toHaveCount(3)
      await expect(open1).toHaveText(["Pasted text #1 · 42 lines", "Pasted text #2 · 3,418 chars", "Pasted text #3 · 12 lines"])
      for (let i = 0; i < 3; i++) expect((await chips.nth(i).boundingBox())!.height).toBeGreaterThanOrEqual(36)
      expect(await input(page).inputValue()).toBe("[Pasted text #1 · 42 lines] and now explain the failures. [Pasted text #2 · 3,418 chars] Also: [Pasted text #3 · 12 lines]")
      // The chips fit the width of the composer and the page does not scroll sideways.
      const row = page.getByTestId("paste-chips")
      expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await page.screenshot({ path: `${SHOTS}/dev44-chips-${name}.png` })

      // The sheet: the whole paste, editable, over the page; a bottom sheet on a phone and a dialog on a wide screen.
      await tap(open1.first())
      await expect(sheet).toBeVisible()
      await expect(page.getByTestId("paste-sheet-title")).toHaveText("Pasted text #1")
      await expect(page.getByTestId("paste-sheet-size")).toHaveText("42 lines")
      await expect(page.getByTestId("paste-sheet-text")).toHaveValue(lines(42))
      await page.waitForTimeout(400) // it slides or fades in
      const box = (await sheet.boundingBox())!
      const viewport = page.viewportSize()!
      if (phone) {
        expect(box.width).toBeGreaterThanOrEqual(width - 1)
        expect(Math.abs(box.y + box.height - viewport.height)).toBeLessThanOrEqual(1)
        expect(box.y).toBeGreaterThan(0)
      } else {
        expect(Math.abs(box.x + box.width / 2 - width / 2)).toBeLessThanOrEqual(2)
        expect(box.width).toBeLessThan(width - 200)
        expect(box.y).toBeGreaterThan(0)
        expect(box.y + box.height).toBeLessThan(viewport.height)
      }
      // A phone's keyboard stays down until the text is tapped; a desktop starts in the text.
      const focusedText = () => page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "paste-sheet-text")
      expect(await focusedText()).toBe(!phone)
      await page.screenshot({ path: `${SHOTS}/dev44-sheet-${name}.png` })

      // Cancel drops an edit; Save keeps it and the chip shows the new size.
      await page.getByTestId("paste-sheet-text").fill(lines(5))
      await tap(page.getByTestId("paste-cancel"))
      await expect(sheet).toHaveCount(0)
      await expect(open1.first()).toHaveText("Pasted text #1 · 42 lines")
      await tap(open1.first())
      await page.getByTestId("paste-sheet-text").fill(lines(43))
      await tap(page.getByTestId("paste-save"))
      await expect(sheet).toHaveCount(0)
      await expect(open1.first()).toHaveText("Pasted text #1 · 43 lines")
      // Esc closes it, as Cancel does.
      await tap(open1.first())
      await page.getByTestId("paste-sheet-text").fill("never kept")
      await page.keyboard.press("Escape")
      await expect(sheet).toHaveCount(0)
      await expect(open1.first()).toHaveText("Pasted text #1 · 43 lines")
      // A tap outside it closes it too when nothing was edited.
      await tap(open1.first())
      await expect(sheet).toBeVisible()
      await page.mouse.click(phone ? width / 2 : 40, 30)
      await expect(sheet).toHaveCount(0)

      // The remove button takes the token out of the text with the chip.
      await tap(page.getByRole("button", { name: "Remove Pasted text #2 · 3,418 chars" }))
      await expect(chips).toHaveCount(2)
      expect(await input(page).inputValue()).toBe("[Pasted text #1 · 43 lines] and now explain the failures.  Also: [Pasted text #3 · 12 lines]")
      await page.screenshot({ path: `${SHOTS}/dev44-chips-removed-${name}.png` })
    })
  })
}

test.describe("Insert as plain text", () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  test("puts the text in the box where the token was, and the chip goes", async ({ page }) => {
    await open(page, { width: 1440 })
    await input(page).click()
    await page.keyboard.type("before ")
    await paste(page, lines(11))
    await page.keyboard.type(" after")
    await page.getByTestId("paste-chip-open").click()
    await page.getByTestId("paste-sheet-text").fill("edited one\nedited two")
    await page.getByTestId("paste-inline").click()
    await expect(page.getByTestId("paste-sheet")).toHaveCount(0)
    await expect(page.getByTestId("paste-chip")).toHaveCount(0)
    expect(await input(page).inputValue()).toBe("before edited one\nedited two after")
  })
})
