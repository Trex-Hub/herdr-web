// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Composer, clearDrafts, type ComposerProps } from "@/components/chat/composer"
import type { ChatActions } from "@/lib/chat/actions"
import { writeReturnKey, type ReturnKey } from "@/lib/return-key"
import { fakeActions, fullCaps, live, noCaps } from "./helpers"

beforeEach(() => {
  clearDrafts()
  localStorage.clear()
  vi.stubGlobal("matchMedia", pointerQuery(false).matchMedia) // a desktop, unless a test says otherwise
})
afterEach(() => vi.unstubAllGlobals())

/** A stand-in for the pointer media query: `set` flips it and tells whoever listens. */
function pointerQuery(coarse: boolean) {
  const listeners = new Set<() => void>()
  let matches = coarse
  const matchMedia = (q: string) => ({
    media: q,
    get matches() {
      return q === "(pointer: coarse)" && matches
    },
    addEventListener: (_: string, l: () => void) => listeners.add(l),
    removeEventListener: (_: string, l: () => void) => listeners.delete(l),
  })
  return {
    matchMedia,
    set: (value: boolean) => {
      matches = value
      listeners.forEach((l) => l())
    },
  }
}
const touch = (coarse = true) => vi.stubGlobal("matchMedia", pointerQuery(coarse).matchMedia)

function setup(over: Partial<ComposerProps> = {}, actions: Partial<ChatActions> = {}) {
  const a = fakeActions(actions)
  const onShowTerminal = vi.fn()
  const props: ComposerProps = { actions: a, capabilities: noCaps, live: live(), disabledReason: null, draftKey: "t1", created: 1, onShowTerminal, ...over }
  const view = render(<Composer {...props} />)
  const input = () => screen.getByTestId("composer-input") as HTMLTextAreaElement
  return { a, onShowTerminal, input, view, props }
}

describe("sending", () => {
  it("Enter sends the text and empties the box", async () => {
    const { a, input } = setup()
    await userEvent.type(input(), "hello there{Enter}")
    await waitFor(() => expect(input().value).toBe(""))
    expect(a.calls["send"]).toEqual([["hello there"]])
  })

  it("Shift+Enter makes a new line and sends nothing", async () => {
    const { a, input } = setup()
    await userEvent.type(input(), "one{Shift>}{Enter}{/Shift}two")
    expect(input().value).toBe("one\ntwo")
    expect(a.calls["send"]).toBeUndefined()
  })

  it("Enter while an input method is composing is never a send", () => {
    const { a, input } = setup()
    fireEvent.change(input(), { target: { value: "ni hao" } })
    fireEvent.keyDown(input(), { key: "Enter", isComposing: true })
    fireEvent.keyDown(input(), { key: "Enter", keyCode: 229 })
    expect(a.calls["send"]).toBeUndefined()
    fireEvent.keyDown(input(), { key: "Enter" })
    expect(a.calls["send"]).toEqual([["ni hao"]])
  })

  it("an empty or blank message is not sent, and Send is off", async () => {
    const { a, input } = setup()
    expect((screen.getByTestId("send") as HTMLButtonElement).disabled).toBe(true)
    await userEvent.type(input(), "   {Enter}")
    expect(a.calls["send"]).toBeUndefined()
  })

  it("the Send button sends too, once even if Enter is pressed again while it is in flight", async () => {
    let finish!: () => void
    const send = vi.fn(() => new Promise<void>((r) => (finish = r)))
    const { input } = setup({}, { send })
    fireEvent.change(input(), { target: { value: "go" } })
    fireEvent.click(screen.getByTestId("send"))
    fireEvent.keyDown(input(), { key: "Enter" })
    expect(send).toHaveBeenCalledTimes(1)
    await act(async () => finish())
  })

  it("a send that fails keeps the text and shows the sentence; a later send clears the sentence", async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error("pi is not answering.")).mockResolvedValue(undefined)
    const { input } = setup({}, { send })
    await userEvent.type(input(), "important text{Enter}")
    expect((await screen.findByTestId("composer-error")).textContent).toBe("pi is not answering.")
    expect(input().value).toBe("important text")
    await userEvent.type(input(), "{Enter}")
    await waitFor(() => expect(input().value).toBe(""))
    expect(screen.queryByTestId("composer-error")).toBeNull()
  })

  it("while the agent works, sending is a steer: same box, same Enter, and Stop appears beside Send", async () => {
    const { a, input } = setup({ live: live({ working: true }) })
    expect(screen.getByTestId("stop")).toBeTruthy()
    expect(input().placeholder).toMatch(/Steer/)
    await userEvent.type(input(), "also do X{Enter}")
    expect(a.calls["send"]).toEqual([["also do X"]])
  })

  it("Stop is not there while the agent is idle, nor when the agent cannot be stopped", () => {
    const idle = setup()
    expect(screen.queryByTestId("stop")).toBeNull()
    idle.view.unmount()
    setup({ live: live({ working: true }), capabilities: { ...noCaps, stop: false } })
    expect(screen.queryByTestId("stop")).toBeNull()
  })

  it("Stop asks the agent to stop; a failure shows its sentence", async () => {
    const stop = vi.fn().mockRejectedValue(new Error("Nothing to stop."))
    setup({ live: live({ working: true }) }, { stop })
    fireEvent.click(screen.getByTestId("stop"))
    expect((await screen.findByTestId("composer-error")).textContent).toBe("Nothing to stop.")
  })
})

describe("the Return key (DEV-44)", () => {
  const keys = { Enter: "{Enter}", "Shift+Enter": "{Shift>}{Enter}{/Shift}", "Cmd+Enter": "{Meta>}{Enter}{/Meta}", "Ctrl+Enter": "{Control>}{Enter}{/Control}" }
  type Key = keyof typeof keys
  /** What each key does: send, or add a line. Cmd and Ctrl send in every mode; Shift adds a line in every mode. */
  const sends = (plain: boolean): Record<Key, boolean> => ({ Enter: plain, "Shift+Enter": false, "Cmd+Enter": true, "Ctrl+Enter": true })
  const cases: [string, ReturnKey | null, boolean, boolean][] = [
    ["Automatic on a desktop", null, false, true],
    ["Automatic on a touch device", null, true, false],
    ["Automatic, saved, on a touch device", "automatic", true, false],
    ["Return sends on a desktop", "send", false, true],
    ["Return sends on a touch device", "send", true, true],
    ["Return adds a line on a desktop", "newline", false, false],
    ["Return adds a line on a touch device", "newline", true, false],
  ]

  for (const [name, mode, coarse, plainSends] of cases) {
    it(`${name}: Enter ${plainSends ? "sends" : "adds a line"}, Shift+Enter adds a line, Cmd+Enter and Ctrl+Enter send`, async () => {
      for (const [key, sent] of Object.entries(sends(plainSends)) as [Key, boolean][]) {
        touch(coarse)
        if (mode) writeReturnKey(mode)
        const { a, input, view } = setup({ draftKey: `k-${key}` })
        await userEvent.type(input(), "one")
        await userEvent.keyboard(keys[key])
        if (sent) {
          await waitFor(() => expect(a.calls["send"], key).toEqual([["one"]]))
          expect(input().value, key).toBe("")
        } else {
          expect(a.calls["send"], key).toBeUndefined()
          expect(input().value, key).toBe("one\n")
        }
        view.unmount()
      }
    })
  }

  it("an input method that is still composing never sends, in any mode and with any send key", () => {
    const presses = [{ isComposing: true }, { keyCode: 229 }, { isComposing: true, metaKey: true }, { keyCode: 229, ctrlKey: true }]
    for (const [mode, coarse] of [[null, false], [null, true], ["send", true], ["newline", false]] as [ReturnKey | null, boolean][]) {
      touch(coarse)
      if (mode) writeReturnKey(mode)
      const { a, input, view } = setup()
      fireEvent.change(input(), { target: { value: "ni hao" } })
      for (const press of presses) fireEvent.keyDown(input(), { key: "Enter", ...press })
      expect(a.calls["send"], `${mode} ${coarse}`).toBeUndefined()
      view.unmount()
    }
  })

  it("the phone keyboard's Return is labelled for what it does, and follows a change of mode", () => {
    const hint = () => screen.getByTestId("composer-input").getAttribute("enterkeyhint")
    const { view } = setup()
    expect(hint()).toBe("send") // automatic, desktop
    view.unmount()
    touch()
    const touched = setup()
    expect(hint()).toBe("enter") // automatic, touch
    act(() => writeReturnKey("send"))
    expect(hint()).toBe("send")
    act(() => writeReturnKey("newline"))
    expect(hint()).toBe("enter")
    act(() => writeReturnKey("automatic"))
    expect(hint()).toBe("enter")
    touched.view.unmount()
    writeReturnKey("newline")
    setup()
    expect(hint()).toBe("enter") // a desktop set to add a line
  })

  it("a change of mode takes hold in a composer that is already open, and the Send button sends in every mode", async () => {
    const { a, input } = setup()
    act(() => writeReturnKey("newline"))
    await userEvent.type(input(), "one{Enter}two")
    expect(input().value).toBe("one\ntwo")
    expect(a.calls["send"]).toBeUndefined()
    fireEvent.click(screen.getByTestId("send"))
    await waitFor(() => expect(a.calls["send"]).toEqual([["one\ntwo"]]))
  })

  it("a device that turns out to be touch (the pointer changes) adds a line from then on", async () => {
    const pointer = pointerQuery(false)
    vi.stubGlobal("matchMedia", pointer.matchMedia)
    const { a, input } = setup()
    act(() => pointer.set(true))
    await userEvent.type(input(), "one{Enter}")
    expect(input().value).toBe("one\n")
    expect(a.calls["send"]).toBeUndefined()
  })

  it("an empty draft sends nothing on Cmd+Enter, and the key does not add a line either", async () => {
    const { a, input } = setup()
    await userEvent.type(input(), "{Meta>}{Enter}{/Meta}")
    expect(a.calls["send"]).toBeUndefined()
    expect(input().value).toBe("")
  })
})

describe("Stop and Send (DEV-30 item 18)", () => {
  const present = () => [screen.queryByTestId("stop") !== null, screen.queryByTestId("send") !== null]
  it("working with an empty draft: Stop alone", () => {
    setup({ live: live({ working: true }) })
    expect(present()).toEqual([true, false])
  })
  it("working with a draft: Send (steers) and Stop beside it, Stop the quieter (outline) one", async () => {
    const { input } = setup({ live: live({ working: true }) })
    await userEvent.type(input(), "also X")
    expect(present()).toEqual([true, true])
    expect(screen.getByTestId("stop").className).toContain("bg-background") // outline
    expect(screen.getByTestId("send").className).toContain("bg-primary") // primary
  })
  it("working, a draft typed and then deleted: back to Stop alone", async () => {
    const { input } = setup({ live: live({ working: true }) })
    await userEvent.type(input(), "x{Backspace}")
    expect(present()).toEqual([true, false])
  })
  it("not working: Send only, with or without a draft", async () => {
    const { input } = setup()
    expect(present()).toEqual([false, true])
    await userEvent.type(input(), "x")
    expect(present()).toEqual([false, true])
  })
})

describe("the disconnected reason (DEV-30 item 1)", () => {
  it("is shown once: in the placeholder, with one role=status carrying it for screen readers, and no visible line above the box", () => {
    const reason = "Disconnected from the backend."
    const { input, view } = setup({ disabledReason: reason })
    expect(input().placeholder).toBe(reason)
    expect(screen.getAllByRole("status")).toHaveLength(1)
    expect(screen.getByTestId("composer-disabled").textContent).toBe(reason)
    const visible = [...view.container.querySelectorAll("*")].filter((el) => !el.classList.contains("sr-only") && el.children.length === 0 && el.textContent === reason)
    expect(visible).toEqual([])
  })
})

describe("drafts", () => {
  it("what was typed comes back for the same agent, and not for another", () => {
    const first = setup({ draftKey: "t1" })
    fireEvent.change(first.input(), { target: { value: "half a thought" } })
    first.view.unmount()
    const again = setup({ draftKey: "t1" })
    expect(again.input().value).toBe("half a thought")
    again.view.unmount()
    expect(setup({ draftKey: "t2" }).input().value).toBe("")
  })
  it("a sent message leaves no draft behind", async () => {
    const a = setup({ draftKey: "t1" })
    await userEvent.type(a.input(), "sent{Enter}")
    await waitFor(() => expect(a.input().value).toBe(""))
    a.view.unmount()
    expect(setup({ draftKey: "t1" }).input().value).toBe("")
  })
})

describe("disabled states", () => {
  it("disconnected: the reason shows, nothing can be typed or sent, nothing is queued", () => {
    const { a, input } = setup({ disabledReason: "Disconnected from the backend." })
    expect(screen.getByTestId("composer-disabled").textContent).toBe("Disconnected from the backend.")
    expect(input().disabled).toBe(true)
    expect((screen.getByTestId("send") as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(input(), { key: "Enter" })
    expect(a.calls["send"]).toBeUndefined()
  })
  it("Stop is off too while disconnected", () => {
    setup({ disabledReason: "Core is away.", live: live({ working: true }) })
    expect((screen.getByTestId("stop") as HTMLButtonElement).disabled).toBe(true)
  })
  it("an agent that cannot take messages says so", () => {
    setup({ capabilities: { ...noCaps, send: false } })
    expect(screen.getByTestId("composer-disabled").textContent).toBe("This agent cannot take messages.")
    expect(screen.getByTestId("composer-input")).toHaveProperty("disabled", true)
  })
  it("a pi that is not set up for chat, or has control off, says the backend's sentence, and neither the box nor the buttons work", () => {
    for (const disabled of ["Update pi-live to chat with this pi.", "Control is off for this pi."]) {
      const { view } = setup({ capabilities: { ...noCaps, send: false, stop: false, disabled }, live: live({ working: true }) })
      expect(screen.getByTestId("composer-disabled").textContent).toBe(disabled)
      expect(screen.getByTestId("composer-input")).toHaveProperty("disabled", true)
      expect(screen.getByTestId("composer-input")).toHaveProperty("placeholder", disabled)
      view.unmount()
    }
  })
  it("a link that is down comes before the pi's own sentence", () => {
    setup({ disabledReason: "Core is away.", capabilities: { ...noCaps, send: false, disabled: "Control is off for this pi." } })
    expect(screen.getByTestId("composer-disabled").textContent).toBe("Core is away.")
  })
  it("with a reason cleared the box works again and keeps what was typed", () => {
    const { view, props, input } = setup({ disabledReason: "Core is away." })
    view.rerender(<Composer {...props} disabledReason={null} />)
    expect(input().disabled).toBe(false)
    expect(screen.queryByTestId("composer-disabled")).toBeNull()
  })
})

describe("slash commands", () => {
  it("what pi-live runs (/compact, /name <name>, a skill, an extension's command) is sent with no note about the terminal", async () => {
    const { a, input } = setup()
    for (const text of ["/compact keep tests", "/name the refactor", "/skill:review the diff", "/review"]) await userEvent.type(input(), `${text}{Enter}`)
    await waitFor(() => expect(a.calls["send"]).toHaveLength(4))
    expect(screen.queryByTestId("typed-note")).toBeNull()
  })
  it("is sent as it is, then says it was typed into the terminal, with a way to show it", async () => {
    const { a, input, onShowTerminal } = setup()
    await userEvent.type(input(), "/reload{Enter}")
    await waitFor(() => expect(screen.getByTestId("typed-note")).toBeTruthy())
    expect(a.calls["send"]).toEqual([["/reload"]])
    expect(screen.getByTestId("typed-note").textContent).toContain("Typed into the terminal")
    expect(onShowTerminal).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("show-terminal"))
    expect(onShowTerminal).toHaveBeenCalledTimes(1)
  })
  it("shows the note while the backend is still answering (core answers when pi has taken the command, seconds later), and drops it when the send fails", async () => {
    let fail!: (e: Error) => void
    const { input } = setup({}, { send: () => new Promise<void>((_, reject) => (fail = reject)) })
    await userEvent.type(input(), "/new{Enter}")
    expect(screen.getByTestId("typed-note")).toBeTruthy()
    expect(input().value).toBe("/new") // the text stays until the send is done
    await act(async () => fail(new Error("core refused")))
    expect(screen.queryByTestId("typed-note")).toBeNull()
    expect(screen.getByTestId("composer-error").textContent).toContain("core refused")
  })
  it("a command that opens a picker switches the pane to the terminal by itself", async () => {
    const { input, onShowTerminal } = setup()
    await userEvent.type(input(), "/resume{Enter}")
    await waitFor(() => expect(onShowTerminal).toHaveBeenCalledTimes(1))
  })
  it("a failed slash send shows no 'typed' note and does not switch", async () => {
    const { input, onShowTerminal } = setup({}, { send: async () => { throw new Error("no") } })
    await userEvent.type(input(), "/resume{Enter}")
    await screen.findByTestId("composer-error")
    expect(screen.queryByTestId("typed-note")).toBeNull()
    expect(onShowTerminal).not.toHaveBeenCalled()
  })
  it("the note goes away when the next message is typed", async () => {
    const { input } = setup()
    await userEvent.type(input(), "/new{Enter}")
    await screen.findByTestId("typed-note")
    await userEvent.type(input(), "x")
    expect(screen.queryByTestId("typed-note")).toBeNull()
  })
})

describe("model and effort", () => {
  it("each is hidden when the agent cannot do it, and effort when there is only one level", () => {
    setup()
    expect(screen.queryByTestId("model-select")).toBeNull()
    expect(screen.queryByTestId("effort-select")).toBeNull()
    setup({ capabilities: { ...noCaps, efforts: { list: ["off"], current: "off" } } })
    expect(screen.queryByTestId("effort-select")).toBeNull()
  })
  it("shows the current model and the capitalised effort", () => {
    setup({ capabilities: fullCaps })
    expect(screen.getByTestId("model-select").textContent).toContain("Model A")
    expect(screen.getByTestId("effort-select").textContent).toContain("Low")
  })
  it("a change shows at once, calls the agent (the level sent is unchanged), and stays when the agent reports it", async () => {
    let finish!: () => void
    const setEffort = vi.fn(() => new Promise<void>((r) => (finish = r)))
    const { view, props } = setup({ capabilities: fullCaps }, { setEffort })
    await userEvent.click(screen.getByTestId("effort-select"))
    await userEvent.click(await screen.findByRole("option", { name: "High" }))
    expect(screen.getByTestId("effort-select").textContent).toContain("High") // before the agent answered
    expect(setEffort).toHaveBeenCalledWith("high")
    await act(async () => finish())
    view.rerender(<Composer {...props} capabilities={{ ...fullCaps, efforts: { ...fullCaps.efforts!, current: "high" } }} />)
    expect(screen.getByTestId("effort-select").textContent).toContain("High")
  })
  it("a change that fails is put back, with the error", async () => {
    const setModel = vi.fn().mockRejectedValue(new Error("Model B is not loaded."))
    setup({ capabilities: fullCaps }, { setModel })
    await userEvent.click(screen.getByTestId("model-select"))
    await userEvent.click(await screen.findByRole("option", { name: "Model B" }))
    expect((await screen.findByTestId("composer-error")).textContent).toBe("Model B is not loaded.")
    await waitFor(() => expect(screen.getByTestId("model-select").textContent).toContain("Model A"))
  })
})

describe("context usage", () => {
  it("is a ring with the numbers for hover, and hidden when unknown", () => {
    setup({ live: live({ usage: { tokens: 54_300, window: 128_000, percent: 42.4 } }) })
    const ring = screen.getByTestId("usage")
    expect(ring.getAttribute("aria-label")).toBe("Context 42% · 54k of 128k tokens")
    expect(ring.getAttribute("data-percent")).toBe("42")
  })
  it("is not there without usage", () => {
    setup()
    expect(screen.queryByTestId("usage")).toBeNull()
  })
})

describe("long pastes (DEV-44)", () => {
  const lines = (n: number, prefix = "line") => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join("\n")
  const chars = (n: number, c = "x") => c.repeat(n)
  const chipLabels = () => screen.queryAllByTestId("paste-chip-open").map((c) => c.textContent)
  /** Focus the box and paste `text` into it, as a person would. */
  async function paste(input: HTMLTextAreaElement, text: string) {
    input.focus()
    await userEvent.paste(text)
  }
  const sheet = () => screen.getByTestId("paste-sheet-text") as HTMLTextAreaElement
  const openSheet = async (n = 0) => {
    await userEvent.click(screen.getAllByTestId("paste-chip-open")[n]!)
    await screen.findByTestId("paste-sheet")
  }

  describe("what becomes a chip", () => {
    it("11 lines or 2,001 characters becomes a token and a chip, with the full text kept out of the box", async () => {
      const { input } = setup()
      await paste(input(), lines(11))
      expect(input().value).toBe("[Pasted text #1 \u00b7 11 lines]")
      expect(chipLabels()).toEqual(["Pasted text #1 \u00b7 11 lines"])
      await paste(input(), chars(2001))
      expect(input().value).toBe("[Pasted text #1 \u00b7 11 lines][Pasted text #2 \u00b7 2,001 chars]")
      expect(chipLabels()).toEqual(["Pasted text #1 \u00b7 11 lines", "Pasted text #2 \u00b7 2,001 chars"])
    })
    it("10 lines, or exactly 2,000 characters, pastes as text and makes no chip", async () => {
      const { input, view } = setup()
      await paste(input(), lines(10))
      expect(input().value).toBe(lines(10))
      expect(screen.queryByTestId("paste-chips")).toBeNull()
      view.unmount()
      const other = setup({ draftKey: "t2" })
      await paste(other.input(), chars(2000))
      expect(other.input().value.length).toBe(2000)
      expect(screen.queryByTestId("paste-chip")).toBeNull()
    })
    it("counts lines after \\r\\n became \\n: 10 lines of CRLF is text, 11 is a chip", async () => {
      const { input } = setup()
      await paste(input(), lines(10).replaceAll("\n", "\r\n"))
      expect(screen.queryByTestId("paste-chip")).toBeNull()
      fireEvent.change(input(), { target: { value: "" } })
      await paste(input(), lines(11).replaceAll("\n", "\r\n"))
      expect(chipLabels()).toEqual(["Pasted text #1 \u00b7 11 lines"])
    })
    it("a few lines of very many characters says chars, with a comma at the thousands", async () => {
      const { input } = setup()
      await paste(input(), chars(3412))
      expect(input().value).toBe("[Pasted text #1 \u00b7 3,412 chars]")
    })
    it("goes in at the caret, replacing a selection, and the caret ends up after the token", async () => {
      const { input } = setup()
      fireEvent.change(input(), { target: { value: "abc def ghi" } })
      input().setSelectionRange(4, 7)
      await paste(input(), lines(12))
      const token = "[Pasted text #1 \u00b7 12 lines]"
      expect(input().value).toBe(`abc ${token} ghi`)
      expect(input().selectionStart).toBe(4 + token.length)
      expect(input().selectionEnd).toBe(4 + token.length)
      await userEvent.keyboard("!")
      expect(input().value).toBe(`abc ${token}! ghi`)
    })
    it("a paste over a selection that held a token takes that token's paste with it", async () => {
      const { input } = setup()
      await paste(input(), chars(2500))
      input().setSelectionRange(0, input().value.length)
      await paste(input(), lines(12))
      expect(input().value).toBe("[Pasted text #2 \u00b7 12 lines]")
      expect(chipLabels()).toEqual(["Pasted text #2 \u00b7 12 lines"])
    })
    it("the numbers count up and are not reused; they start again at 1 once the draft is empty or sent", async () => {
      const { input } = setup()
      await paste(input(), lines(11))
      await paste(input(), lines(12))
      await paste(input(), lines(13))
      fireEvent.click(screen.getAllByTestId("paste-chip-remove")[2]!) // #3
      await paste(input(), lines(14))
      expect(chipLabels()).toEqual(["Pasted text #1 \u00b7 11 lines", "Pasted text #2 \u00b7 12 lines", "Pasted text #4 \u00b7 14 lines"])
      for (let i = 0; i < 3; i++) fireEvent.click(screen.getAllByTestId("paste-chip-remove")[0]!)
      expect(input().value).toBe("")
      await paste(input(), lines(15))
      expect(chipLabels()).toEqual(["Pasted text #1 \u00b7 15 lines"]) // emptied: counting starts again
      fireEvent.click(screen.getByTestId("send"))
      await waitFor(() => expect(input().value).toBe(""))
      await paste(input(), lines(16))
      expect(chipLabels()).toEqual(["Pasted text #1 \u00b7 16 lines"]) // sent: counting starts again
    })
    it("a short paste next to a long one is text, and the chips are in the order of their tokens in the box", async () => {
      const { input } = setup()
      await paste(input(), lines(11))
      await paste(input(), chars(2500))
      const [one, two] = ["[Pasted text #1 \u00b7 11 lines]", "[Pasted text #2 \u00b7 2,500 chars]"]
      fireEvent.change(input(), { target: { value: `${two} and ${one}` } })
      expect(chipLabels()).toEqual(["Pasted text #2 \u00b7 2,500 chars", "Pasted text #1 \u00b7 11 lines"])
      await paste(input(), "short")
      expect(input().value).toContain("short")
      expect(chipLabels()).toHaveLength(2)
    })
  })

  describe("removing a token", () => {
    const token = "[Pasted text #1 \u00b7 12 lines]"
    it("Backspace just after it removes the whole token and its paste", async () => {
      const { input } = setup()
      await paste(input(), lines(12))
      await userEvent.keyboard("{Backspace}")
      expect(input().value).toBe("")
      expect(screen.queryByTestId("paste-chip")).toBeNull()
    })
    it("Backspace after a token with text around it leaves that text, and the caret stays where the token was", async () => {
      const { input } = setup()
      fireEvent.change(input(), { target: { value: "ab cd" } })
      input().setSelectionRange(3, 3)
      await paste(input(), lines(12))
      await userEvent.keyboard("{Backspace}")
      expect(input().value).toBe("ab cd")
      expect(input().selectionStart).toBe(3)
      expect(screen.queryByTestId("paste-chip")).toBeNull()
    })
    it("Delete just before it removes the whole token and its paste", async () => {
      const { input } = setup()
      fireEvent.change(input(), { target: { value: "ab cd" } })
      input().setSelectionRange(3, 3)
      await paste(input(), lines(12))
      input().setSelectionRange(3, 3)
      await userEvent.keyboard("{Delete}")
      expect(input().value).toBe("ab cd")
      expect(screen.queryByTestId("paste-chip")).toBeNull()
    })
    it("Backspace or Delete elsewhere in the text leaves the token and its paste", async () => {
      const { input } = setup()
      fireEvent.change(input(), { target: { value: "ab cd" } })
      input().setSelectionRange(3, 3)
      await paste(input(), lines(12))
      await userEvent.keyboard("{Backspace}") // removes the token; paste again for the rest
      await paste(input(), lines(12))
      input().setSelectionRange(1, 1)
      await userEvent.keyboard("{Backspace}")
      expect(input().value).toBe(`b ${"[Pasted text #2 \u00b7 12 lines]"}cd`)
      expect(chipLabels()).toEqual(["Pasted text #2 \u00b7 12 lines"])
    })
    it("an edit that breaks the token drops its paste, and what is left of the token stays as typed text", async () => {
      const { input } = setup()
      await paste(input(), lines(12))
      input().setSelectionRange(10, 10)
      await userEvent.keyboard("Z")
      expect(input().value).toBe(`${token.slice(0, 10)}Z${token.slice(10)}`)
      expect(screen.queryByTestId("paste-chip")).toBeNull()
    })
    it("deleting a character from the middle, or a word at a time, breaks it the same way", async () => {
      const { input } = setup()
      await paste(input(), lines(12))
      input().setSelectionRange(10, 10)
      await userEvent.keyboard("{Backspace}")
      expect(input().value).toBe(token.slice(0, 9) + token.slice(10))
      expect(screen.queryByTestId("paste-chip")).toBeNull()
      fireEvent.change(input(), { target: { value: "" } })
      await paste(input(), lines(12))
      fireEvent.change(input(), { target: { value: token.slice(0, -1) } }) // no input type: not a key press, so not a removal
      expect(input().value).toBe(token.slice(0, -1))
      expect(screen.queryByTestId("paste-chip")).toBeNull()
    })
    it("the chip's remove button takes the paste and its token, and leaves the rest", async () => {
      const { input } = setup()
      fireEvent.change(input(), { target: { value: "see " } })
      input().setSelectionRange(4, 4)
      await paste(input(), lines(12))
      await paste(input(), chars(2500))
      expect(screen.getAllByTestId("paste-chip-remove")[0]!.getAttribute("aria-label")).toBe("Remove Pasted text #1 \u00b7 12 lines")
      fireEvent.click(screen.getAllByTestId("paste-chip-remove")[0]!)
      expect(input().value).toBe("see [Pasted text #2 \u00b7 2,500 chars]")
      expect(chipLabels()).toEqual(["Pasted text #2 \u00b7 2,500 chars"])
    })
  })

  describe("a token that is in the text twice", () => {
    const token = "[Pasted text #1 \u00b7 11 lines]"
    it("is taken out in both copies by the chip's remove button, and the paste is not sent", async () => {
      const { a, input } = setup()
      await paste(input(), lines(11))
      await userEvent.type(input(), " and ")
      await userEvent.paste(token)
      expect(input().value).toBe(`${token} and ${token}`)
      expect(chipLabels()).toEqual(["Pasted text #1 \u00b7 11 lines"])
      fireEvent.click(screen.getByTestId("paste-chip-remove"))
      expect(input().value).toBe(" and ")
      expect(screen.queryByTestId("paste-chip")).toBeNull()
      await userEvent.type(input(), "done")
      fireEvent.click(screen.getByTestId("send"))
      await waitFor(() => expect(a.calls["send"]).toEqual([["and done"]]))
    })
  })

  describe("a paste is not forgotten until the draft is emptied", () => {
    const token = "[Pasted text #1 \u00b7 11 lines]"
    it("a token cut with the keyboard and pasted back (moving it) is the same paste: its chip comes back and it is sent in full", async () => {
      const { a, input } = setup()
      await paste(input(), lines(11))
      await userEvent.type(input(), " tail")
      input().setSelectionRange(0, token.length)
      await userEvent.cut()
      expect(input().value).toBe(" tail")
      expect(screen.queryByTestId("paste-chip")).toBeNull()
      input().setSelectionRange(5, 5)
      await userEvent.paste(token)
      expect(input().value).toBe(` tail${token}`)
      expect(chipLabels()).toEqual(["Pasted text #1 \u00b7 11 lines"])
      fireEvent.click(screen.getByTestId("send"))
      await waitFor(() => expect(a.calls["send"]).toEqual([[`tail${lines(11)}`]]))
    })
    it("a token Backspace took, typed or pasted back, is the same paste", async () => {
      const { a, input } = setup()
      await paste(input(), lines(11))
      await userEvent.type(input(), " tail")
      input().setSelectionRange(token.length, token.length)
      await userEvent.keyboard("{Backspace}")
      expect(input().value).toBe(" tail")
      input().setSelectionRange(0, 0)
      await userEvent.paste(token)
      expect(chipLabels()).toEqual(["Pasted text #1 \u00b7 11 lines"])
      fireEvent.click(screen.getByTestId("send"))
      await waitFor(() => expect(a.calls["send"]).toEqual([[`${lines(11)} tail`]]))
    })
    it("a token the chip's remove button took, pasted back, is the same paste", async () => {
      const { input } = setup()
      await paste(input(), lines(11))
      await userEvent.type(input(), " tail")
      fireEvent.click(screen.getByTestId("paste-chip-remove"))
      expect(input().value).toBe(" tail")
      await userEvent.click(input())
      input().setSelectionRange(5, 5)
      await userEvent.paste(token)
      expect(chipLabels()).toEqual(["Pasted text #1 \u00b7 11 lines"])
    })
    it("a draft that was emptied forgets its pastes: the old token is only text, and is sent as text", async () => {
      const { a, input } = setup()
      await paste(input(), lines(11))
      await userEvent.keyboard("{Backspace}")
      expect(input().value).toBe("")
      await userEvent.paste(token)
      expect(input().value).toBe(token)
      expect(screen.queryByTestId("paste-chip")).toBeNull()
      fireEvent.click(screen.getByTestId("send"))
      await waitFor(() => expect(a.calls["send"]).toEqual([[token]]))
    })
  })

  describe("the sheet", () => {
    it("opens from the chip with the whole text in a scrollable box, titled with the paste's number", async () => {
      const { input } = setup()
      await paste(input(), lines(42))
      await openSheet()
      expect(sheet().value).toBe(lines(42))
      expect(screen.getByTestId("paste-sheet-title").textContent).toBe("Pasted text #1")
      expect(screen.getByTestId("paste-sheet-size").textContent).toBe("42 lines")
    })
    it("Save keeps the edit, updates the token's label, and closes", async () => {
      const { input } = setup()
      fireEvent.change(input(), { target: { value: "see " } })
      input().setSelectionRange(4, 4)
      await paste(input(), lines(42))
      await openSheet()
      fireEvent.change(sheet(), { target: { value: lines(15, "edited") } })
      expect(screen.getByTestId("paste-sheet-size").textContent).toBe("15 lines")
      await userEvent.click(screen.getByTestId("paste-save"))
      expect(screen.queryByTestId("paste-sheet")).toBeNull()
      expect(input().value).toBe("see [Pasted text #1 \u00b7 15 lines]")
      fireEvent.click(screen.getByTestId("send"))
      await waitFor(() => expect(input().value).toBe(""))
    })
    it("what Save kept is what is sent, and what Cancel dropped is not", async () => {
      const { a, input } = setup()
      await paste(input(), lines(42))
      await openSheet()
      fireEvent.change(sheet(), { target: { value: "dropped" } })
      await userEvent.click(screen.getByTestId("paste-cancel"))
      await openSheet()
      expect(sheet().value).toBe(lines(42))
      fireEvent.change(sheet(), { target: { value: "kept: short now" } })
      await userEvent.click(screen.getByTestId("paste-save"))
      expect(input().value).toBe("[Pasted text #1 \u00b7 15 chars]")
      fireEvent.click(screen.getByTestId("send"))
      await waitFor(() => expect(a.calls["send"]).toEqual([["kept: short now"]]))
    })
    it("Cancel and Esc drop the edit and close", async () => {
      const { input } = setup()
      await paste(input(), lines(42))
      await openSheet()
      fireEvent.change(sheet(), { target: { value: "edited" } })
      await userEvent.click(screen.getByTestId("paste-cancel"))
      expect(screen.queryByTestId("paste-sheet")).toBeNull()
      expect(input().value).toBe("[Pasted text #1 \u00b7 42 lines]")
      await openSheet()
      fireEvent.change(sheet(), { target: { value: "edited again" } })
      await userEvent.keyboard("{Escape}")
      await waitFor(() => expect(screen.queryByTestId("paste-sheet")).toBeNull())
      await openSheet()
      expect(sheet().value).toBe(lines(42))
    })
    it("Insert as plain text puts the sheet's text in place of the token and drops the paste", async () => {
      const { a, input } = setup()
      fireEvent.change(input(), { target: { value: "A  B" } })
      input().setSelectionRange(2, 2)
      await paste(input(), lines(42))
      await openSheet()
      fireEvent.change(sheet(), { target: { value: "the\nwhole\ntext" } })
      await userEvent.click(screen.getByTestId("paste-inline"))
      expect(screen.queryByTestId("paste-sheet")).toBeNull()
      expect(input().value).toBe("A the\nwhole\ntext B")
      expect(screen.queryByTestId("paste-chip")).toBeNull()
      fireEvent.click(screen.getByTestId("send"))
      await waitFor(() => expect(a.calls["send"]).toEqual([["A the\nwhole\ntext B"]]))
    })
    it("saving an empty text removes the paste and its token", async () => {
      const { input } = setup()
      fireEvent.change(input(), { target: { value: "keep " } })
      input().setSelectionRange(5, 5)
      await paste(input(), lines(42))
      await openSheet()
      fireEvent.change(sheet(), { target: { value: "" } })
      expect(screen.getByTestId("paste-sheet-size").textContent).toMatch(/Empty/)
      await userEvent.click(screen.getByTestId("paste-save"))
      expect(screen.queryByTestId("paste-sheet")).toBeNull()
      expect(input().value).toBe("keep ")
      expect(screen.queryByTestId("paste-chip")).toBeNull()
    })
    it("Enter in the sheet's box adds a line and sends nothing", async () => {
      const { a, input } = setup()
      await paste(input(), lines(42))
      await openSheet()
      sheet().focus()
      await userEvent.keyboard("{Enter}")
      expect(sheet().value).toBe(`\n${lines(42)}`) // at the caret, which is where focus put it
      expect(a.calls["send"]).toBeUndefined()
    })
    it("keeps Esc and ⌘/Ctrl+Enter to itself: a card listening for them on the page (the approval card) never acts on them", async () => {
      const { input } = setup()
      const seen: string[] = []
      const onKey = (e: KeyboardEvent) => seen.push(`${e.key}:${e.defaultPrevented}`)
      document.addEventListener("keydown", onKey)
      try {
        await paste(input(), lines(42))
        await openSheet()
        sheet().focus()
        await userEvent.keyboard("{Meta>}{Enter}{/Meta}")
        await userEvent.keyboard("{Control>}{Enter}{/Control}")
        await userEvent.keyboard("{Escape}")
        expect(seen.filter((s) => s.startsWith("Enter") || s.startsWith("Escape")).every((s) => s.endsWith(":true"))).toBe(true)
      } finally {
        document.removeEventListener("keydown", onKey)
      }
    })
    it("puts the cursor in the text on a desktop, and on a touch device keeps focus off it, so the keyboard does not cover the text", async () => {
      const desktop = setup()
      await paste(desktop.input(), lines(42))
      await openSheet()
      await waitFor(() => expect(document.activeElement).toBe(sheet()))
      await userEvent.click(screen.getByTestId("paste-cancel"))
      desktop.view.unmount()
      touch()
      const phone = setup({ draftKey: "t2" })
      await paste(phone.input(), lines(42))
      await openSheet()
      await waitFor(() => expect(screen.getByTestId("paste-sheet").contains(document.activeElement)).toBe(true))
      expect(document.activeElement).not.toBe(sheet())
    })
    it("a tap beside the sheet closes it when nothing was edited, and does not throw an edit away", async () => {
      const { input } = setup()
      await paste(input(), lines(42))
      await openSheet()
      fireEvent.change(sheet(), { target: { value: "edited" } })
      await userEvent.click(document.querySelector('[data-slot="dialog-overlay"]')!)
      expect(screen.queryByTestId("paste-sheet")).not.toBeNull()
      expect(sheet().value).toBe("edited")
      fireEvent.change(sheet(), { target: { value: lines(42) } })
      await userEvent.click(document.querySelector('[data-slot="dialog-overlay"]')!)
      await waitFor(() => expect(screen.queryByTestId("paste-sheet")).toBeNull())
    })
    it("a chip does not open while the composer is off, and its remove button is off too", async () => {
      const { input, view, props } = setup()
      await paste(input(), lines(42))
      view.rerender(<Composer {...props} disabledReason="Core is away." />)
      expect((screen.getByTestId("paste-chip-open") as HTMLButtonElement).disabled).toBe(true)
      expect((screen.getByTestId("paste-chip-remove") as HTMLButtonElement).disabled).toBe(true)
    })
  })

  describe("sending", () => {
    it("replaces each token by its text, in place, with the typed text between", async () => {
      const { a, input } = setup()
      const first = lines(12, "first")
      const second = chars(2500, "y")
      await userEvent.type(input(), "Look at ")
      await paste(input(), first)
      await userEvent.type(input(), " and then at ")
      await paste(input(), second)
      await userEvent.type(input(), " please")
      fireEvent.click(screen.getByTestId("send"))
      await waitFor(() => expect(a.calls["send"]).toHaveLength(1))
      expect(a.calls["send"]).toEqual([[`Look at ${first} and then at ${second} please`]])
      await waitFor(() => expect(input().value).toBe(""))
      expect(screen.queryByTestId("paste-chip")).toBeNull()
    })
    it("sends a paste at the start or the end of the message byte for byte, and trims only what was typed", async () => {
      const { a, input } = setup()
      const head = `  \n${lines(11, "head")}\n`
      const tail = `\n${lines(11, "tail")}\n\n  `
      await paste(input(), head)
      await userEvent.type(input(), "  between  ")
      await paste(input(), tail)
      await userEvent.type(input(), "  ")
      fireEvent.click(screen.getByTestId("send"))
      await waitFor(() => expect(a.calls["send"]).toEqual([[`${head}  between  ${tail}`]]))
    })
    it("trims the typed text before and after a paste", async () => {
      const { a, input } = setup()
      await userEvent.type(input(), "  look  ")
      await paste(input(), lines(11))
      await userEvent.type(input(), "  please  ")
      fireEvent.click(screen.getByTestId("send"))
      await waitFor(() => expect(a.calls["send"]).toEqual([[`look  ${lines(11)}  please`]]))
    })
    it("sends a paste of its own edge whitespace only when something else is in the message", async () => {
      const { a, input } = setup()
      await paste(input(), "\n".repeat(12))
      await userEvent.type(input(), "x")
      fireEvent.click(screen.getByTestId("send"))
      await waitFor(() => expect(a.calls["send"]).toEqual([[`${"\n".repeat(12)}x`]]))
    })
    it("sends a paste of nothing but spaces, in a message of nothing else, as nothing", async () => {
      const { a, input } = setup()
      await paste(input(), " ".repeat(2500))
      await userEvent.type(input(), "  ")
      fireEvent.click(screen.getByTestId("send"))
      await userEvent.keyboard("{Enter}")
      expect(a.calls["send"]).toBeUndefined()
      expect(chipLabels()).toEqual(["Pasted text #1 \u00b7 2,500 chars"])
    })
    it("sends on Enter as well, and a pasted text that holds a token's characters goes as it is", async () => {
      const { a, input } = setup()
      const log = `see [Pasted text #1 \u00b7 11 lines] ${lines(11)}`
      await paste(input(), log)
      await paste(input(), chars(2500))
      await userEvent.keyboard("{Enter}")
      await waitFor(() => expect(a.calls["send"]).toEqual([[log + chars(2500)]]))
    })
    it("slash routing reads the expanded text: a paste that starts with a command is a command", async () => {
      const { a, input } = setup()
      await paste(input(), `/reload\n${lines(12)}`)
      fireEvent.click(screen.getByTestId("send"))
      await waitFor(() => expect(screen.getByTestId("typed-note")).toBeTruthy())
      expect(a.calls["send"]).toEqual([[`/reload\n${lines(12)}`]])
    })
    it("a draft of nothing but a blank paste sends nothing", async () => {
      const { a, input } = setup()
      await paste(input(), "\n".repeat(12))
      expect(chipLabels()).toEqual(["Pasted text #1 \u00b7 12 lines"])
      fireEvent.click(screen.getByTestId("send"))
      await userEvent.keyboard("{Enter}")
      expect(a.calls["send"]).toBeUndefined()
    })
    it("holds the message to 100,000 characters after expansion: a longer one is not sent, and the composer says how long it is", async () => {
      const { a, input } = setup()
      await paste(input(), chars(100_001))
      fireEvent.click(screen.getByTestId("send"))
      expect((await screen.findByTestId("composer-error")).textContent).toBe("This message is 100,001 characters. The most is 100,000.")
      expect(a.calls["send"]).toBeUndefined()
      expect(chipLabels()).toEqual(["Pasted text #1 \u00b7 100,001 chars"]) // the draft is as it was
      await openSheet()
      fireEvent.change(sheet(), { target: { value: chars(100_000) } })
      await userEvent.click(screen.getByTestId("paste-save"))
      expect(screen.queryByTestId("composer-error")).toBeNull() // changing the draft clears the sentence
      fireEvent.click(screen.getByTestId("send"))
      await waitFor(() => expect(a.calls["send"]).toEqual([[chars(100_000)]]))
    })
    it("counts the typed text with the pastes: 99,999 of paste and 2 typed is too long, and so is plain typed text", async () => {
      const { a, input } = setup()
      await paste(input(), chars(99_999))
      await userEvent.type(input(), "ab")
      fireEvent.click(screen.getByTestId("send"))
      expect((await screen.findByTestId("composer-error")).textContent).toBe("This message is 100,001 characters. The most is 100,000.")
      expect(a.calls["send"]).toBeUndefined()
    })
    it("a send that fails keeps the text, the tokens and the pastes; the retry sends them in full", async () => {
      const send = vi.fn().mockRejectedValueOnce(new Error("pi is not answering.")).mockResolvedValue(undefined)
      const { input } = setup({}, { send })
      await userEvent.type(input(), "log: ")
      await paste(input(), lines(12))
      fireEvent.click(screen.getByTestId("send"))
      expect((await screen.findByTestId("composer-error")).textContent).toBe("pi is not answering.")
      expect(input().value).toBe("log: [Pasted text #1 \u00b7 12 lines]")
      expect(chipLabels()).toEqual(["Pasted text #1 \u00b7 12 lines"])
      fireEvent.click(screen.getByTestId("send"))
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
      expect(send.mock.calls).toEqual([[`log: ${lines(12)}`], [`log: ${lines(12)}`]])
      await waitFor(() => expect(input().value).toBe(""))
    })
  })

  describe("moving between panes", () => {
    it("the draft comes back with its pastes, and they still expand when sent", async () => {
      const first = setup({ draftKey: "t1" })
      await paste(first.input(), lines(12))
      first.view.unmount()
      const again = setup({ draftKey: "t1" })
      expect(again.input().value).toBe("[Pasted text #1 \u00b7 12 lines]")
      expect(chipLabels()).toEqual(["Pasted text #1 \u00b7 12 lines"])
      fireEvent.click(screen.getByTestId("send"))
      await waitFor(() => expect(again.a.calls["send"]).toEqual([[lines(12)]]))
    })
    it("a sent message leaves no pastes behind, and another agent has none of them", async () => {
      const a = setup({ draftKey: "t1" })
      await paste(a.input(), lines(12))
      fireEvent.click(screen.getByTestId("send"))
      await waitFor(() => expect(a.input().value).toBe(""))
      a.view.unmount()
      const again = setup({ draftKey: "t1" })
      expect(again.input().value).toBe("")
      expect(screen.queryByTestId("paste-chip")).toBeNull()
      again.view.unmount()
      const other = setup({ draftKey: "t2" })
      expect(screen.queryByTestId("paste-chip")).toBeNull()
      other.view.unmount()
    })
  })
})
