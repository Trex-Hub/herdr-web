// @vitest-environment jsdom
import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Composer } from "@/components/chat/composer"
import { ReturnKeyMenu } from "@/components/shell/return-key-menu"
import { isTouchDevice, readReturnKey, returnSends, writeReturnKey } from "@/lib/return-key"
import { fakeActions, live, noCaps } from "./chat/helpers"

beforeEach(() => localStorage.clear())
afterEach(() => vi.unstubAllGlobals())

describe("the Return key setting (DEV-44)", () => {
  it("is Automatic until chosen, and an unknown value in storage counts as Automatic", () => {
    expect(readReturnKey()).toBe("automatic")
    localStorage.setItem("herdr-web.returnKey", "enter-twice")
    expect(readReturnKey()).toBe("automatic")
  })

  it("is kept in localStorage under herdr-web.returnKey, and survives a reload (a fresh read)", () => {
    writeReturnKey("newline")
    expect(localStorage.getItem("herdr-web.returnKey")).toBe("newline")
    expect(readReturnKey()).toBe("newline")
    writeReturnKey("send")
    expect(localStorage.getItem("herdr-web.returnKey")).toBe("send")
    expect(readReturnKey()).toBe("send")
  })

  it("holds the choice for the page when storage is blocked", () => {
    const blocked = { getItem: () => { throw new Error("blocked") }, setItem: () => { throw new Error("blocked") } }
    vi.stubGlobal("localStorage", blocked)
    writeReturnKey("newline")
    expect(readReturnKey()).toBe("newline")
  })

  it("a touch device is one whose pointer is coarse; a laptop with a touchscreen keeps a fine one and stays a desktop", () => {
    const asked: string[] = []
    vi.stubGlobal("matchMedia", (q: string) => (asked.push(q), { matches: false }))
    expect(isTouchDevice()).toBe(false)
    vi.stubGlobal("matchMedia", (q: string) => (asked.push(q), { matches: true }))
    expect(isTouchDevice()).toBe(true)
    expect(asked).toEqual(["(pointer: coarse)", "(pointer: coarse)"])
  })

  it("Return sends: always when chosen, never when set to add a line, and by the device when Automatic", () => {
    expect(returnSends("send", true)).toBe(true)
    expect(returnSends("newline", false)).toBe(false)
    expect(returnSends("automatic", false)).toBe(true)
    expect(returnSends("automatic", true)).toBe(false)
  })
})

describe("the Return key menu", () => {
  const open = async () => {
    await userEvent.click(screen.getByTestId("return-key"))
    return screen.findAllByRole("menuitemradio")
  }

  it("is an icon button that opens the three choices as a radio group, Automatic checked at first", async () => {
    render(<ReturnKeyMenu />)
    expect(screen.getByTestId("return-key").getAttribute("aria-label")).toBe("Return key")
    const items = await open()
    expect(items.map((i) => i.textContent)).toEqual(["Automatic", "Return sends", "Return adds a line"])
    expect(items.map((i) => i.getAttribute("aria-checked"))).toEqual(["true", "false", "false"])
    expect(items[0]!.closest('[data-slot="dropdown-menu-radio-group"]')).not.toBeNull()
    expect(screen.getByRole("menu").textContent).toContain("Return key")
  })

  it("checks what is saved", async () => {
    writeReturnKey("newline")
    render(<ReturnKeyMenu />)
    expect((await open()).map((i) => i.getAttribute("aria-checked"))).toEqual(["false", "false", "true"])
  })

  it("a choice is saved and the menu closes; opening it again shows the choice checked", async () => {
    render(<ReturnKeyMenu />)
    await userEvent.click((await open())[1]!)
    expect(localStorage.getItem("herdr-web.returnKey")).toBe("send")
    await waitFor(() => expect(screen.queryAllByRole("menuitemradio")).toHaveLength(0))
    expect((await open()).map((i) => i.getAttribute("aria-checked"))).toEqual(["false", "true", "false"])
  })

  it("changes the key of a composer on the same page at once", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} })) // a desktop
    const actions = fakeActions()
    render(
      <>
        <ReturnKeyMenu />
        <Composer actions={actions} capabilities={noCaps} live={live()} disabledReason={null} draftKey="t1" created={1} onShowTerminal={() => {}} />
      </>,
    )
    const input = screen.getByTestId("composer-input") as HTMLTextAreaElement
    await userEvent.click((await open())[2]!)
    await userEvent.type(input, "one{Enter}two")
    expect(input.value).toBe("one\ntwo")
    expect(actions.calls["send"]).toBeUndefined()
    await act(async () => {})
  })
})
