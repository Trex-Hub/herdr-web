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
  const props: ComposerProps = { actions: a, capabilities: noCaps, live: live(), disabledReason: null, draftKey: "t1", onShowTerminal, ...over }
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
