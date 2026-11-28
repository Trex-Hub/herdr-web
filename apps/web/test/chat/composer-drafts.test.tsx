// @vitest-environment jsdom
import { Profiler } from "react"
import { hydrateRoot } from "react-dom/client"
import { renderToString } from "react-dom/server"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Composer, clearDrafts, forgetDrafts, type ComposerProps } from "@/components/chat/composer"
import type { ChatActions } from "@/lib/chat/actions"
import { DRAFT_LIFETIME_MS, DRAFT_PREFIX, SAVE_AFTER_MS } from "@/lib/chat/draft-store"
import { forgetGone, imageUrl } from "@/lib/chat/image-view"
import { fakeActions, imageId, live, noCaps } from "./helpers"

const KEY = `${DRAFT_PREFIX}t1`

beforeEach(() => {
  clearDrafts()
  forgetGone()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function setup(over: Partial<ComposerProps> = {}, actions: Partial<ChatActions> = {}) {
  const a = fakeActions(actions)
  const props: ComposerProps = { actions: a, capabilities: noCaps, live: live(), disabledReason: null, draftKey: "t1", created: 1, onShowTerminal: vi.fn(), ...over }
  const view = render(<Composer {...props} />)
  const input = () => screen.getByTestId("composer-input") as HTMLTextAreaElement
  return { a, input, view, props }
}

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n")
const long = lines(12)
const file = (name = "cat.png", type = "image/png") => new File(["x"], name, { type })
const paste = (el: HTMLElement, text = "", files: File[] = []) => fireEvent.paste(el, { clipboardData: { getData: (t: string) => (t === "text/plain" ? text : ""), files } })
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
const stored = () => {
  const raw = localStorage.getItem(KEY)
  return raw === null ? null : JSON.parse(raw)
}
const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms))
const settle = () => act(async () => {})
const send = () => screen.getByTestId("send") as HTMLButtonElement
const error = () => screen.queryByTestId("composer-error")?.textContent ?? null
const pasteChips = () => screen.queryAllByTestId("paste-chip-open").map((c) => c.textContent)
const imageChips = () => screen.queryAllByTestId("image-chip").map((c) => c.textContent)

/** What a reload does: the page says it is going, and everything in memory is gone. */
function reload(view: { unmount(): void }) {
  window.dispatchEvent(new Event("pagehide"))
  view.unmount()
  forgetDrafts()
}

/** A stored draft as a previous visit left it. */
const seed = (over: Record<string, unknown> = {}, address = "t1") =>
  localStorage.setItem(
    `${DRAFT_PREFIX}${address}`,
    JSON.stringify({ v: 1, created_ms: 1, text: "half a thought", pastes: [], images: [], next: 1, nextImage: 1, savedAt: Date.now(), ...over }),
  )

/** Sends the test answers itself. */
function held() {
  const sends: { text: string; images?: { n: number; id: string }[]; ok(): void; fail(message: string): void }[] = []
  const sendFn: ChatActions["send"] = (text, images) => new Promise<void>((resolve, reject) => sends.push({ text, images, ok: resolve, fail: (m) => reject(new Error(m)) }))
  return { sends, send: sendFn }
}

describe("saving a draft", () => {
  beforeEach(() => vi.useFakeTimers())

  it("drafts live 7 days, and are written 300 ms after typing stops", () => {
    expect(DRAFT_LIFETIME_MS).toBe(7 * 24 * 60 * 60 * 1000)
    expect(SAVE_AFTER_MS).toBe(300)
  })

  it("is written under herdr-web.draft.<address> 300 ms after typing stops, and not before", () => {
    const { input } = setup()
    type(input(), "half a thought")
    advance(299)
    expect(stored()).toBeNull()
    advance(1)
    expect(stored()).toMatchObject({ v: 1, created_ms: 1, text: "half a thought" })
    expect(Object.keys(localStorage).filter((k) => k.startsWith(DRAFT_PREFIX))).toEqual([KEY])
  })

  it("keeps waiting while typing goes on, and one write has the last text", () => {
    const { input } = setup()
    const set = vi.spyOn(Storage.prototype, "setItem")
    type(input(), "a")
    advance(200)
    type(input(), "ab")
    advance(200)
    expect(stored()).toBeNull()
    advance(100)
    expect(stored()!.text).toBe("ab")
    expect(set).toHaveBeenCalledTimes(1)
  })

  it("is written at once when the page goes", () => {
    const { input } = setup()
    type(input(), "half a thought")
    window.dispatchEvent(new Event("pagehide"))
    expect(stored()!.text).toBe("half a thought")
  })

  it("is taken out when it is left empty", () => {
    const { input } = setup()
    type(input(), "half a thought")
    advance(SAVE_AFTER_MS)
    expect(stored()).not.toBeNull()
    type(input(), "")
    advance(SAVE_AFTER_MS)
    expect(stored()).toBeNull()
  })

  it("holds a paste and an image only while their token is in the text; the ones in memory for revival are not stored", async () => {
    const { input } = setup()
    paste(input(), long)
    paste(input(), "", [file()])
    await settle()
    advance(SAVE_AFTER_MS)
    const whole = stored()
    expect(whole.pastes).toEqual([{ n: 1, text: long }])
    expect(whole.images).toEqual([{ n: 1, id: imageId(1), name: "cat.png" }])
    type(input(), "just this") // both tokens are gone
    advance(SAVE_AFTER_MS)
    expect(stored()).toMatchObject({ text: "just this", pastes: [], images: [] })
  })

  it("holds an image that is still going up with no id, and nothing of the file", () => {
    const { input } = setup({}, { uploadImage: () => new Promise<string>(() => {}) })
    paste(input(), "", [file("a.png")])
    advance(SAVE_AFTER_MS)
    expect(stored().images).toEqual([{ n: 1, id: null, name: "a.png" }])
    expect(localStorage.getItem(KEY)).not.toContain("blob:")
  })

  it("does not hold the error line, or what an upload failed with while the composer was away", async () => {
    const first = setup({}, { uploadImage: () => Promise.reject(new Error("The backend refused (status 500).")) })
    type(first.input(), "so ")
    paste(first.input(), "", [file()])
    first.view.unmount() // away, as the upload fails
    await settle()
    const again = setup()
    expect(error()).toBe("The backend refused (status 500).")
    type(again.input(), "after")
    advance(SAVE_AFTER_MS)
    expect(localStorage.getItem(KEY)).not.toContain("refused")
  })

  it("full storage: the draft stays in memory, nothing is said, and the copy from before is gone", () => {
    const first = setup()
    type(first.input(), "first")
    advance(SAVE_AFTER_MS)
    expect(stored()!.text).toBe("first")
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError")
    })
    type(first.input(), "first and more")
    expect(() => advance(SAVE_AFTER_MS)).not.toThrow()
    expect(stored()).toBeNull()
    expect(error()).toBeNull()
    first.view.unmount()
    expect(setup().input().value).toBe("first and more") // in memory, still
  })

  it("blocked storage: it works as it did, in memory", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked")
    })
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked")
    })
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("blocked")
    })
    const { input, view } = setup()
    type(input(), "typed")
    expect(() => advance(SAVE_AFTER_MS)).not.toThrow()
    view.unmount()
    expect(setup().input().value).toBe("typed")
  })
})

describe("loading a draft", () => {
  it("a draft with text, a paste and an image comes back after a reload, whole", async () => {
    const first = setup()
    type(first.input(), "look at ")
    paste(first.input(), long)
    paste(first.input(), "", [file("cat.png")])
    await settle()
    const text = first.input().value
    expect(pasteChips()).toEqual(["Pasted text #1 \u00b7 12 lines"])
    expect(imageChips()).toEqual(["Image #1 · cat.png"])
    reload(first.view)

    const again = setup()
    expect(again.input().value).toBe(text)
    expect(pasteChips()).toEqual(["Pasted text #1 \u00b7 12 lines"])
    expect(imageChips()).toEqual(["Image #1 · cat.png"])
    expect(screen.getByTestId("image-chip").getAttribute("data-state")).toBe("ready")
    expect(again.a.calls["uploadImage"]).toBeUndefined() // nothing goes up again
  })

  it("its thumbnail is the backend's picture, not a local one", async () => {
    const first = setup()
    paste(first.input(), "", [file()])
    await settle()
    reload(first.view)
    setup()
    expect(screen.getByTestId("image-chip-thumb").getAttribute("src")).toBe(imageUrl(imageId(1)))
  })

  it("is in the box in the first commit of a page that was not hydrated: no empty box that fills in", () => {
    seed({ text: "from before" })
    const commits: { phase: string; value: string }[] = []
    const a = fakeActions()
    render(
      <Profiler id="c" onRender={(_id, phase) => commits.push({ phase, value: (document.querySelector("[data-testid=composer-input]") as HTMLTextAreaElement).value })}>
        <Composer actions={a} capabilities={noCaps} live={live()} disabledReason={null} draftKey="t1" created={1} onShowTerminal={() => {}} />
      </Profiler>,
    )
    expect(commits).toEqual([{ phase: "mount", value: "from before" }])
  })

  it("a hydrated page, whose server HTML has a blank box, says nothing about a mismatch, and then shows the draft", async () => {
    seed({ text: "from before" })
    const props = { actions: fakeActions(), capabilities: noCaps, live: live(), disabledReason: null, draftKey: "t1", created: 1, onShowTerminal: () => {} }
    const html = renderToString(<Composer {...props} />)
    expect(html).not.toContain("from before")
    const container = document.createElement("div")
    container.innerHTML = html
    document.body.appendChild(container)
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    let root!: ReturnType<typeof hydrateRoot>
    await act(async () => {
      root = hydrateRoot(container, <Composer {...props} />)
    })
    expect(errors).not.toHaveBeenCalled()
    expect((container.querySelector("[data-testid=composer-input]") as HTMLTextAreaElement).value).toBe("from before")
    act(() => root.unmount())
    container.remove()
  })

  it("a hydrated page says that an image did not finish uploading, the same as one that was not", async () => {
    seed({ text: "see [Image #1] ", images: [{ n: 1, id: null, name: "a.png" }], nextImage: 2 })
    const props = { actions: fakeActions(), capabilities: noCaps, live: live(), disabledReason: null, draftKey: "t1", created: 1, onShowTerminal: () => {} }
    const container = document.createElement("div")
    container.innerHTML = renderToString(<Composer {...props} />)
    document.body.appendChild(container)
    let root!: ReturnType<typeof hydrateRoot>
    await act(async () => {
      root = hydrateRoot(container, <Composer {...props} />)
    })
    expect(container.querySelector("[data-testid=composer-error]")?.textContent).toBe("Image #1 didn't finish uploading. Attach it again.")
    expect((container.querySelector("[data-testid=composer-input]") as HTMLTextAreaElement).value).toBe("see")
    act(() => root.unmount())
    container.remove()
  })

  it("the numbers go on from where they were: the next paste and image are not given a number that is taken", async () => {
    const first = setup()
    paste(first.input(), long)
    paste(first.input(), "", [file()])
    await settle()
    reload(first.view)
    const again = setup()
    paste(again.input(), lines(13))
    paste(again.input(), "", [file("dog.png")])
    await settle()
    expect(pasteChips().sort()).toEqual(["Pasted text #1 \u00b7 12 lines", "Pasted text #2 \u00b7 13 lines"])
    expect(imageChips().sort()).toEqual(["Image #1 · cat.png", "Image #2 · dog.png"])
  })

  it("a restored paste is sent in full", async () => {
    const first = setup()
    type(first.input(), "see ")
    paste(first.input(), long)
    reload(first.view)
    const again = setup()
    fireEvent.keyDown(again.input(), { key: "Enter" })
    await waitFor(() => expect(again.a.calls["send"]).toEqual([[`see ${long}`]]))
  })

  it("a restored image is sent by its id, with its marker", async () => {
    const first = setup()
    paste(first.input(), "", [file()])
    await settle()
    type(first.input(), `${first.input().value}hello`)
    reload(first.view)
    const again = setup()
    fireEvent.keyDown(again.input(), { key: "Enter" })
    await waitFor(() => expect(again.a.calls["send"]).toEqual([["[Image #1] hello", [{ n: 1, id: imageId(1) }]]]))
  })

  it("the same address and another time of creation is another terminal's: nothing comes back, and the copy is taken out", () => {
    seed({ text: "somebody else's" })
    const other = setup({ created: 2 })
    expect(other.input().value).toBe("")
    expect(stored()).toBeNull()
  })

  it("another address does not get it, and it stays for the terminal it is for", () => {
    seed({ text: "for t1" })
    setup({ draftKey: "t2" })
    expect(screen.getByTestId("composer-input")).toHaveProperty("value", "")
    expect(stored()!.text).toBe("for t1")
  })

  it("two terminals with one address in one page are not mixed up in memory either", () => {
    const one = setup({ created: 1 })
    type(one.input(), "mine")
    one.view.unmount()
    expect(setup({ created: 2 }).input().value).toBe("")
  })

  describe("is dropped when it", () => {
    it.each([
      ["is older than 7 days", () => seed({ savedAt: Date.now() - DRAFT_LIFETIME_MS - 5000 })],
      ["is of another version", () => seed({ v: 2 })],
      ["is broken", () => localStorage.setItem(KEY, "{nope")],
      ["is not a draft", () => localStorage.setItem(KEY, JSON.stringify(["half a thought"]))],
      ["has a paste with no text", () => seed({ pastes: [{ n: 1, text: "" }], next: 2 })],
      ["has a counter that is not above its numbers", () => seed({ text: "[Image #1]", images: [{ n: 1, id: imageId(1), name: "a.png" }], nextImage: 1 })],
    ])("%s", (_why, put) => {
      put()
      const { input } = setup()
      expect(input().value).toBe("")
      expect(stored()).toBeNull()
    })

    it("is 7 days old to the millisecond: kept", () => {
      vi.useFakeTimers()
      seed({ savedAt: Date.now() - DRAFT_LIFETIME_MS })
      expect(setup().input().value).toBe("half a thought")
    })
  })

  describe("the sweep, once the page has loaded", () => {
    it("takes out drafts of other terminals not saved for 7 days, broken ones and ones of another version, and leaves everything else", () => {
      seed({ savedAt: Date.now() - DRAFT_LIFETIME_MS - 5000 }, "old")
      seed({}, "fresh")
      seed({ v: 3 }, "other-version")
      localStorage.setItem(`${DRAFT_PREFIX}broken`, "[")
      localStorage.setItem("herdr-web.theme", "dark")
      setup({ draftKey: "somewhere-else" })
      expect(Object.keys(localStorage).sort()).toEqual([`${DRAFT_PREFIX}fresh`, "herdr-web.theme"])
    })

    it("is done once for the page, not for every composer", () => {
      const first = setup({ draftKey: "a" })
      first.view.unmount()
      seed({ savedAt: Date.now() - DRAFT_LIFETIME_MS - 5000 }, "old")
      setup({ draftKey: "b" })
      expect(localStorage.getItem(`${DRAFT_PREFIX}old`)).not.toBeNull()
    })
  })
})

describe("an image that came back from a reload", () => {
  const withImage = (over: Record<string, unknown> = {}) => seed({ text: "see [Image #1] ", images: [{ n: 1, id: imageId(1), name: "cat.png" }], nextImage: 2, ...over })
  const chip = () => screen.getByTestId("image-chip")

  it("shows the stored name and asks the backend for the thumbnail with the cookie, as an <img> does", () => {
    withImage()
    setup()
    expect(imageChips()).toEqual(["Image #1 · cat.png"])
    expect(screen.getByTestId("image-chip-thumb").getAttribute("src")).toBe(imageUrl(imageId(1)))
  })

  it("answered 404 is expired: the chip goes muted, 'Image #1 · expired', and its viewer says so without asking again", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ error: "This image has expired." }), { status: 404 }))
    withImage()
    setup()
    fireEvent.error(screen.getByTestId("image-chip-thumb"))
    await waitFor(() => expect(chip().getAttribute("data-state")).toBe("expired"))
    expect(imageChips()).toEqual(["Image #1 · expired"])
    expect(screen.queryByTestId("image-chip-thumb")).toBeNull()
    fireEvent.click(screen.getByTestId("image-chip-open"))
    expect(within(screen.getByTestId("image-viewer")).getByTestId("image-viewer-gone").textContent).toBe("This image has expired.")
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(imageUrl(imageId(1)), { credentials: "include" })
  })

  it("Send says why, from the backend, and the draft stays whole and editable", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 404 }))
    withImage()
    const refusal = "Image #1 has expired. Remove it and attach it again."
    const { input } = setup({}, { send: vi.fn(() => Promise.reject(new Error(refusal))) })
    fireEvent.error(screen.getByTestId("image-chip-thumb"))
    await waitFor(() => expect(chip().getAttribute("data-state")).toBe("expired"))
    fireEvent.click(send())
    await waitFor(() => expect(error()).toBe(refusal))
    expect(input().value).toBe("see [Image #1] ")
    expect(input().readOnly).toBe(false)
    expect(imageChips()).toEqual(["Image #1 · expired"])
    fireEvent.click(screen.getByTestId("image-chip-remove")) // remove it and attach it again, as it says
    expect(input().value).toBe("see")
  })

  it("another failure to load is not expired: the chip keeps its name, with an icon in place of the broken picture", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 503 }))
    withImage()
    setup()
    fireEvent.error(screen.getByTestId("image-chip-thumb"))
    await waitFor(() => expect(screen.queryByTestId("image-chip-thumb")).toBeNull())
    expect(screen.getByTestId("image-chip-icon")).toBeTruthy()
    expect(chip().getAttribute("data-state")).toBe("ready")
    expect(imageChips()).toEqual(["Image #1 · cat.png"])
  })

  it("its viewer, opened before the thumbnail has said anything, learns from the backend that the picture is gone", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 404 }))
    withImage()
    setup()
    fireEvent.click(screen.getByTestId("image-chip-open"))
    fireEvent.error(screen.getByTestId("image-viewer-image"))
    await waitFor(() => expect(screen.getByTestId("image-viewer-gone").textContent).toBe("This image has expired."))
    expect(chip().getAttribute("data-state")).toBe("expired")
  })

  it("opens the viewer on the backend's picture", () => {
    withImage()
    setup()
    fireEvent.click(screen.getByTestId("image-chip-open"))
    expect(screen.getByTestId("image-viewer-image").getAttribute("src")).toBe(imageUrl(imageId(1)))
    expect(screen.getByTestId("image-viewer-title").textContent).toBe("Image #1")
  })

  it("one that did not finish uploading when the page went loses its marker, and the error line says to attach it again", () => {
    vi.useFakeTimers()
    seed({ text: "see [Image #1] and more", images: [{ n: 1, id: null, name: "a.png" }], nextImage: 2 })
    const { input } = setup()
    expect(input().value).toBe("see and more")
    expect(imageChips()).toEqual([])
    expect(error()).toBe("Image #1 didn't finish uploading. Attach it again.")
    advance(SAVE_AFTER_MS) // the copy in storage does not still have it
    expect(stored()).toMatchObject({ text: "see and more", images: [] })
  })

  it("says it for each one, and keeps the ones that did finish", () => {
    seed({
      text: "[Image #1] [Image #2] [Image #3] ",
      images: [{ n: 1, id: imageId(1), name: "a.png" }, { n: 2, id: null, name: "b.png" }, { n: 3, id: null, name: "c.png" }],
      nextImage: 4,
    })
    setup()
    expect(imageChips()).toEqual(["Image #1 · a.png"])
    expect(error()).toBe("Image #2 didn't finish uploading. Attach it again. Image #3 didn't finish uploading. Attach it again.")
  })

  it("the sentence is not there after another reload: it is not stored", () => {
    seed({ text: "see [Image #1] ", images: [{ n: 1, id: null, name: "a.png" }], nextImage: 2 })
    const first = setup()
    expect(error()).not.toBeNull()
    reload(first.view)
    setup()
    expect(error()).toBeNull()
  })
})

describe("while a send waits for its answer", () => {
  const start = async (over: Partial<ComposerProps> = {}) => {
    const h = held()
    const s = setup(over, { send: h.send })
    type(s.input(), "go ")
    paste(s.input(), long)
    paste(s.input(), "", [file()])
    await settle()
    const text = s.input().value
    fireEvent.keyDown(s.input(), { key: "Enter" })
    expect(h.sends).toHaveLength(1)
    return { ...s, ...h, text }
  }
  const draftOf = (input: HTMLTextAreaElement) => ({ text: input.value, pastes: pasteChips(), images: imageChips() })

  it("the box is read-only, not disabled, and Send, + and the chips' Remove are off", async () => {
    const { input } = await start()
    expect(input().readOnly).toBe(true)
    expect(input().disabled).toBe(false)
    expect(send().disabled).toBe(true)
    expect((screen.getByTestId("attach") as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByTestId("paste-chip-remove") as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByTestId("paste-chip-open") as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByTestId("image-chip-remove") as HTMLButtonElement).disabled).toBe(true)
  })

  it("sends what was in the box, once: a second Enter, Cmd+Enter, Ctrl+Enter or a tap on Send do not send again", async () => {
    const { input, sends, text } = await start()
    fireEvent.keyDown(input(), { key: "Enter" })
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true })
    fireEvent.keyDown(input(), { key: "Enter", ctrlKey: true })
    fireEvent.click(send())
    fireEvent.click(send())
    expect(sends).toHaveLength(1)
    expect(sends[0]!.text).toBe(`go ${long} [Image #1]`)
    expect(sends[0]!.images).toEqual([{ n: 1, id: imageId(1) }])
    expect(input().value).toBe(text)
  })

  it("typing, a paste of text, a paste of a long text, a paste of an image, a drop and the picker add nothing", async () => {
    const { input, sends, a } = await start()
    const before = draftOf(input())
    fireEvent.change(input(), { target: { value: `${input().value} second` } })
    paste(input(), "short text")
    paste(input(), lines(20))
    paste(input(), "", [file("late.png")])
    fireEvent.drop(input().closest("[data-slot=input-group]")!, { dataTransfer: { types: ["Files"], files: [file("dropped.png")], dropEffect: "" } })
    fireEvent.change(screen.getByTestId("attach-input"), { target: { files: [file("picked.png")] } })
    await settle()
    expect(draftOf(input())).toEqual(before)
    expect(a.calls["uploadImage"]).toHaveLength(1) // the one that was in the draft: nothing was picked up from the clipboard, the drop or the picker
    expect(sends).toHaveLength(1)
  })

  it("cut and undo change nothing", async () => {
    const { input } = await start()
    const before = draftOf(input())
    fireEvent.input(input(), { target: { value: "go " }, inputType: "deleteByCut" })
    expect(draftOf(input())).toEqual(before)
    fireEvent.input(input(), { target: { value: "" }, inputType: "historyUndo" })
    fireEvent.input(input(), { target: { value: "something else" }, inputType: "historyRedo" })
    expect(draftOf(input())).toEqual(before)
  })

  it("success empties the box, for good, and it takes input again", async () => {
    const { input, sends } = await start()
    await act(async () => sends[0]!.ok())
    expect(input().value).toBe("")
    expect(input().readOnly).toBe(false)
    expect(pasteChips()).toEqual([])
    expect(imageChips()).toEqual([])
    type(input(), "second")
    expect(input().value).toBe("second")
    expect(send().disabled).toBe(false)
  })

  it("after success, what is typed is saved again: the key is open", async () => {
    vi.useFakeTimers()
    const h = held()
    const { input } = setup({}, { send: h.send })
    type(input(), "going")
    fireEvent.keyDown(input(), { key: "Enter" })
    await act(async () => h.sends[0]!.ok())
    type(input(), "the next one")
    advance(SAVE_AFTER_MS)
    expect(stored()!.text).toBe("the next one")
  })

  it("is out of storage from the start of the send, and a page that goes during the wait does not write it back", async () => {
    vi.useFakeTimers()
    const h = held()
    const { input } = setup({}, { send: h.send })
    type(input(), "going")
    advance(SAVE_AFTER_MS)
    expect(stored()!.text).toBe("going")
    fireEvent.keyDown(input(), { key: "Enter" })
    expect(stored()).toBeNull()
    window.dispatchEvent(new Event("pagehide"))
    advance(SAVE_AFTER_MS * 3)
    expect(stored()).toBeNull()
    await act(async () => h.sends[0]!.ok())
    advance(SAVE_AFTER_MS * 3)
    expect(stored()).toBeNull()
  })

  it("a reload during the wait shows an empty box", async () => {
    const { view, sends } = await start()
    reload(view)
    const again = setup()
    expect(again.input().value).toBe("")
    expect(sends).toHaveLength(1)
  })

  it("answered after you left the pane: the draft is gone, in memory and in storage, and coming back shows an empty box", async () => {
    const { view, sends } = await start()
    view.unmount()
    await act(async () => sends[0]!.ok())
    expect(stored()).toBeNull()
    const back = setup()
    expect(back.input().value).toBe("")
    expect(pasteChips()).toEqual([])
    expect(imageChips()).toEqual([])
    expect(back.a.calls["send"]).toBeUndefined()
  })

  it("a box that is shown again while the send still waits is read-only too, and success empties that one", async () => {
    const { view, sends, text } = await start()
    view.unmount()
    const back = setup({}, { send: sends.length ? held().send : undefined })
    expect(back.input().value).toBe(text)
    expect(back.input().readOnly).toBe(true)
    expect(send().disabled).toBe(true)
    fireEvent.keyDown(back.input(), { key: "Enter" })
    expect(back.a.calls["send"]).toBeUndefined()
    await act(async () => sends[0]!.ok())
    expect(back.input().value).toBe("")
    expect(back.input().readOnly).toBe(false)
  })

  describe("two boxes for one draft", () => {
    it("are both read-only while the send waits, both empty after success, and both open after a failure, whichever started it", async () => {
      const h = held()
      const one = setup({}, { send: h.send })
      const two = render(<Composer actions={fakeActions({ send: h.send })} capabilities={noCaps} live={live()} disabledReason={null} draftKey="t1" created={1} onShowTerminal={() => {}} />)
      const [a, b] = screen.getAllByTestId("composer-input") as HTMLTextAreaElement[]
      type(a!, "shared")
      expect(b!.value).toBe("shared")
      fireEvent.keyDown(a!, { key: "Enter" })
      expect(a!.readOnly).toBe(true)
      expect(b!.readOnly).toBe(true)
      await act(async () => h.sends[0]!.fail("Cannot reach the backend."))
      expect(a!.readOnly).toBe(false)
      expect(b!.readOnly).toBe(false)
      fireEvent.keyDown(b!, { key: "Enter" })
      expect(h.sends).toHaveLength(2)
      await act(async () => h.sends[1]!.ok())
      expect(a!.value).toBe("")
      expect(b!.value).toBe("")
      two.unmount()
      one.view.unmount()
    })

    it("boxes that did not send hear of the answer too: the one that sent is gone", async () => {
      const h = held()
      const sender = setup({}, { send: h.send })
      type(sender.input(), "going")
      fireEvent.keyDown(sender.input(), { key: "Enter" })
      sender.view.unmount()
      const props = { capabilities: noCaps, live: live(), disabledReason: null, draftKey: "t1", created: 1, onShowTerminal: () => {} }
      render(<Composer actions={fakeActions()} {...props} />)
      render(<Composer actions={fakeActions()} {...props} />)
      const boxes = screen.getAllByTestId("composer-input") as HTMLTextAreaElement[]
      expect(boxes.map((b) => b.readOnly)).toEqual([true, true])
      await act(async () => h.sends[0]!.fail("Cannot reach the backend."))
      expect(boxes.map((b) => b.readOnly)).toEqual([false, false])
      expect(boxes.map((b) => b.value)).toEqual(["going", "going"])
    })
  })

  describe("a send that fails", () => {
    it("makes the box editable again, with the draft whole, and says why", async () => {
      const { input, sends, text } = await start()
      await act(async () => sends[0]!.fail("The agent did not answer."))
      expect(input().readOnly).toBe(false)
      expect(input().value).toBe(text)
      expect(pasteChips()).toEqual(["Pasted text #1 \u00b7 12 lines"])
      expect(imageChips()).toEqual(["Image #1 · cat.png"])
      expect(error()).toBe("The agent did not answer.")
      expect(send().disabled).toBe(false)
      type(input(), `${text}more`)
      expect(input().value).toBe(`${text}more`)
    })

    it("one the backend gives up on after its time is the same: an error, and the box is editable again", async () => {
      const { input, sends } = await start()
      await act(async () => sends[0]!.fail("pi did not answer in time."))
      expect(input().readOnly).toBe(false)
      expect(error()).toBe("pi did not answer in time.")
    })

    it("can be sent again", async () => {
      const { input, sends } = await start()
      await act(async () => sends[0]!.fail("Cannot reach the backend."))
      fireEvent.keyDown(input(), { key: "Enter" })
      expect(sends).toHaveLength(2)
      expect(sends[1]!.text).toBe(sends[0]!.text)
    })

    it("is written back to storage 300 ms after, and not by a page that goes before: the browser may have cut the send off as it went", async () => {
      vi.useFakeTimers()
      const { sends, text, input } = await start()
      await act(async () => sends[0]!.fail("Cannot reach the backend."))
      window.dispatchEvent(new Event("pagehide"))
      expect(stored()).toBeNull()
      advance(SAVE_AFTER_MS)
      expect(stored()!.text).toBe(text)
      expect(stored()!.pastes).toHaveLength(1)
      expect(stored()!.images).toHaveLength(1)
      expect(input().readOnly).toBe(false)
    })

    it("and once something is typed in the box, a page that goes writes it at once", async () => {
      const { sends, text, input } = await start()
      await act(async () => sends[0]!.fail("Cannot reach the backend."))
      type(input(), `${text}more`)
      window.dispatchEvent(new Event("pagehide"))
      expect(stored()!.text).toBe(`${text}more`)
    })

    it("while you were away: the draft is whole when you are back, and says why", async () => {
      const { view, sends, text } = await start()
      view.unmount()
      await act(async () => sends[0]!.fail("Cannot reach the backend."))
      const back = setup()
      expect(back.input().value).toBe(text)
      expect(back.input().readOnly).toBe(false)
      expect(error()).toBe("Cannot reach the backend.")
    })
  })

  describe("another tab of the browser", () => {
    beforeEach(() => vi.useFakeTimers())
    const theirs = (text = "the other tab's words") => seed({ text, savedAt: Date.now() + 5000 })

    it("saved a draft while this tab's send waited: the send succeeding leaves it", async () => {
      const h = held()
      const { input } = setup({}, { send: h.send })
      type(input(), "going out")
      advance(SAVE_AFTER_MS)
      fireEvent.keyDown(input(), { key: "Enter" })
      expect(stored()).toBeNull()
      theirs()
      await act(async () => h.sends[0]!.ok())
      expect(stored()!.text).toBe("the other tab's words")
      // The draft this tab keeps, now blank, is written in its turn, 300 ms later or as the page goes: it takes nothing out.
      advance(SAVE_AFTER_MS)
      window.dispatchEvent(new Event("pagehide"))
      expect(stored()!.text).toBe("the other tab's words")
    })

    it("saved a draft while this tab's send waited: the page that goes right after the success leaves it too", async () => {
      const h = held()
      const { input } = setup({}, { send: h.send })
      type(input(), "going out")
      advance(SAVE_AFTER_MS)
      fireEvent.keyDown(input(), { key: "Enter" })
      theirs()
      await act(async () => h.sends[0]!.ok())
      window.dispatchEvent(new Event("pagehide")) // the blank draft is still waiting for its 300 ms
      expect(stored()!.text).toBe("the other tab's words")
    })

    it("saved a draft after this tab's: emptying this tab's box leaves it", () => {
      const { input } = setup()
      type(input(), "this tab's words")
      advance(SAVE_AFTER_MS)
      expect(stored()!.text).toBe("this tab's words")
      theirs()
      type(input(), "")
      advance(SAVE_AFTER_MS)
      window.dispatchEvent(new Event("pagehide"))
      expect(stored()!.text).toBe("the other tab's words")
    })

    it("emptying this tab's box takes out the copy this tab saved", () => {
      const { input } = setup()
      type(input(), "this tab's words")
      advance(SAVE_AFTER_MS)
      type(input(), "")
      advance(SAVE_AFTER_MS)
      expect(stored()).toBeNull()
    })

    it("saved a draft before this tab's send: starting the send leaves it, and so does its success", async () => {
      const h = held()
      const { input } = setup({}, { send: h.send })
      type(input(), "going out")
      advance(SAVE_AFTER_MS)
      theirs()
      fireEvent.keyDown(input(), { key: "Enter" })
      expect(stored()!.text).toBe("the other tab's words")
      await act(async () => h.sends[0]!.ok())
      expect(stored()!.text).toBe("the other tab's words")
    })

    it("a draft restored at load and sent with no edit is taken out when the send starts, and stays out", async () => {
      seed({ text: "from a visit before" })
      const h = held()
      const { input } = setup({}, { send: h.send })
      expect(input().value).toBe("from a visit before")
      fireEvent.keyDown(input(), { key: "Enter" })
      expect(stored()).toBeNull()
      await act(async () => h.sends[0]!.ok())
      expect(stored()).toBeNull()
    })

    it("a draft restored at load, which the other tab has saved over, is left by this tab's send", async () => {
      seed({ text: "from a visit before" })
      const h = held()
      const { input } = setup({}, { send: h.send })
      theirs()
      fireEvent.keyDown(input(), { key: "Enter" })
      await act(async () => h.sends[0]!.ok())
      expect(stored()!.text).toBe("the other tab's words")
    })

    it("a send that fails gives this tab's draft back over the other tab's: the last to save wins", async () => {
      const h = held()
      const { input } = setup({}, { send: h.send })
      type(input(), "going out")
      advance(SAVE_AFTER_MS)
      fireEvent.keyDown(input(), { key: "Enter" })
      theirs()
      await act(async () => h.sends[0]!.fail("Cannot reach the backend."))
      advance(SAVE_AFTER_MS)
      expect(stored()!.text).toBe("going out")
    })
  })

  it("a paste sheet left open cannot save into the draft while the send waits, and the sent paste is not written back after success", async () => {
    const h = held()
    const { input } = setup({}, { send: h.send })
    paste(input(), long)
    fireEvent.click(screen.getByTestId("paste-chip-open"))
    await screen.findByTestId("paste-sheet")
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true }) // the send starts behind the open sheet
    expect(h.sends).toHaveLength(1)
    fireEvent.change(screen.getByTestId("paste-sheet-text"), { target: { value: "an edit that must not land" } })
    fireEvent.click(screen.getByTestId("paste-save"))
    expect(pasteChips()).toEqual(["Pasted text #1 \u00b7 12 lines"]) // the draft as it was sent
    expect(input().value).toBe("[Pasted text #1 \u00b7 12 lines]")
    await act(async () => h.sends[0]!.ok())
    expect(screen.queryByTestId("paste-sheet")).toBeNull()
    expect(input().value).toBe("")
    expect(pasteChips()).toEqual([])
    window.dispatchEvent(new Event("pagehide"))
    expect(stored()).toBeNull()
    expect(h.sends[0]!.text).toBe(long)
  })

  it("the sheet's Insert as plain text is refused the same way", async () => {
    const h = held()
    const { input } = setup({}, { send: h.send })
    paste(input(), long)
    fireEvent.click(screen.getByTestId("paste-chip-open"))
    await screen.findByTestId("paste-sheet")
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true })
    fireEvent.click(screen.getByTestId("paste-inline"))
    expect(input().value).toBe("[Pasted text #1 \u00b7 12 lines]")
    await act(async () => h.sends[0]!.ok())
    expect(input().value).toBe("")
  })

  describe("an input method composing when Send is tapped", () => {
    it("sends what is in the box once, and leaves nothing half-composed behind when it answers", async () => {
      const h = held()
      const { input } = setup({}, { send: h.send })
      fireEvent.compositionStart(input())
      type(input(), "nihao") // the composing text is in the box, underlined
      fireEvent.keyDown(input(), { key: "Enter", isComposing: true }) // Return picks a candidate: not a send
      fireEvent.keyDown(input(), { key: "Enter", keyCode: 229 })
      expect(h.sends).toHaveLength(0)
      fireEvent.click(send())
      fireEvent.click(send())
      expect(h.sends).toHaveLength(1)
      expect(h.sends[0]!.text).toBe("nihao")
      // the tap takes the focus, and the composition ends with its text, into a box that is read-only
      fireEvent.compositionEnd(input(), { data: "你好" })
      type(input(), "你好")
      expect(input().value).toBe("nihao")
      await act(async () => h.sends[0]!.ok())
      expect(input().value).toBe("")
      expect(h.sends).toHaveLength(1)
    })
  })
})
