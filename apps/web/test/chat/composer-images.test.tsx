// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { IMAGE_HEIC_MESSAGE, IMAGE_TYPE_MESSAGE } from "@herdr-web/protocol"
import { Composer, clearDrafts, type ComposerProps } from "@/components/chat/composer"
import type { ChatActions } from "@/lib/chat/actions"
import { fakeActions, fullCaps, imageId, live, noCaps } from "./helpers"

beforeEach(() => clearDrafts())
afterEach(() => vi.restoreAllMocks())

const file = (name = "shot.png", type = "image/png", size?: number) => {
  const f = new File(["x"], name, { type })
  if (size !== undefined) Object.defineProperty(f, "size", { value: size })
  return f
}

/** Uploads the test finishes, or fails, itself. */
function held() {
  const ups: { blob: Blob; progress(f: number): void; ok(id: string): void; fail(message: string): void }[] = []
  const uploadImage: ChatActions["uploadImage"] = (blob, onProgress) => new Promise<string>((resolve, reject) => ups.push({ blob, progress: onProgress, ok: resolve, fail: (m) => reject(new Error(m)) }))
  return { ups, uploadImage }
}

function setup(over: Partial<ComposerProps> = {}, actions: Partial<ChatActions> = {}) {
  const a = fakeActions(actions)
  const props: ComposerProps = { actions: a, capabilities: noCaps, live: live(), disabledReason: null, draftKey: "t1", created: 1, onShowTerminal: vi.fn(), ...over }
  const view = render(<Composer {...props} />)
  const input = () => screen.getByTestId("composer-input") as HTMLTextAreaElement
  return { a, input, view, props }
}

const pasteFiles = (el: HTMLElement, files: File[], text = "") => fireEvent.paste(el, { clipboardData: { getData: (t: string) => (t === "text/plain" ? text : ""), files } })
const chips = () => screen.queryAllByTestId("image-chip")
const chipLabels = () => chips().map((c) => c.textContent)
const sendButton = () => screen.getByTestId("send") as HTMLButtonElement
const error = () => screen.queryByTestId("composer-error")?.textContent ?? null
/** Every upload has finished, as the fake backend's default gives it. */
const settle = () => act(async () => {})

describe("adding by paste", () => {
  it("an image on the clipboard becomes a marker at the caret, a chip, and an upload that starts at once", async () => {
    const { input, a } = setup()
    const f = file()
    pasteFiles(input(), [f])
    expect(input().value).toBe("[Image #1] ")
    expect(chips()).toHaveLength(1)
    expect(chipLabels()[0]).toBe("Image #1 · shot.png")
    expect(screen.getByTestId("image-chip-thumb").getAttribute("src")).toMatch(/^blob:/)
    await waitFor(() => expect(a.calls["uploadImage"]).toHaveLength(1))
    expect(a.calls["uploadImage"]![0]![0]).toBe(f) // nothing to draw smaller: the file itself
  })

  it("goes in at the caret, with a space where one is needed, and replaces what is selected", () => {
    const { input } = setup()
    fireEvent.change(input(), { target: { value: "look at this and that" } })
    input().focus()
    input().setSelectionRange(8, 8)
    pasteFiles(input(), [file()])
    expect(input().value).toBe("look at [Image #1] this and that")
    fireEvent.change(input(), { target: { value: "one SELECTED two" } })
    input().setSelectionRange(4, 12)
    pasteFiles(input(), [file("b.png")])
    expect(input().value).toBe("one [Image #2] two")
  })

  it("text with the image wins: it is pasted as text, and nothing is attached", () => {
    const { input, a } = setup()
    const event = pasteFiles(input(), [file()], "some words")
    expect(event).toBe(true) // not prevented: the browser puts the text in
    expect(chips()).toHaveLength(0)
    expect(a.calls["uploadImage"]).toBeUndefined()
  })

  it("long text with the image becomes a paste chip, and still no image", async () => {
    const { input, a } = setup()
    pasteFiles(input(), [file()], Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n"))
    expect(screen.getAllByTestId("paste-chip")).toHaveLength(1)
    expect(chips()).toHaveLength(0)
    expect(a.calls["uploadImage"]).toBeUndefined()
  })

  it("takes the note about a command typed into the terminal away, as typing does", async () => {
    const { input } = setup()
    await userEvent.type(input(), "/reload{Enter}")
    await waitFor(() => expect(screen.getByTestId("typed-note")).toBeTruthy())
    pasteFiles(input(), [file()])
    expect(screen.queryByTestId("typed-note")).toBeNull()
  })

  it("text alone, and nothing at all, are not images", () => {
    const { input, a } = setup()
    pasteFiles(input(), [], "just words")
    pasteFiles(input(), [])
    expect(chips()).toHaveLength(0)
    expect(a.calls["uploadImage"]).toBeUndefined()
  })

  it("several images are in the order they came, each at the end of the one before", () => {
    const { input } = setup()
    pasteFiles(input(), [file("a.png"), file("b.jpg", "image/jpeg"), file("c.webp", "image/webp")])
    expect(input().value).toBe("[Image #1] [Image #2] [Image #3] ")
    expect(chipLabels()).toEqual(["Image #1 · a.png", "Image #2 · b.jpg", "Image #3 · c.webp"])
  })

  it("a file with no name is shown as an image", () => {
    const { input } = setup()
    pasteFiles(input(), [file("")])
    expect(chipLabels()[0]).toBe("Image #1 · image")
  })
})

describe("adding by drop", () => {
  const target = () => screen.getByTestId("composer-input").closest("[data-slot=input-group]") as HTMLElement
  const files = (...f: File[]) => ({ dataTransfer: { types: ["Files"], files: f, dropEffect: "" } })

  it("shows a drop state while files are dragged over, and not for dragged text", () => {
    setup()
    fireEvent.dragEnter(target(), files(file()))
    expect(screen.getByTestId("drop-overlay").textContent).toBe("Drop images to attach")
    expect(target().getAttribute("data-dropping")).toBe("true")
    fireEvent.dragLeave(target(), files(file()))
    expect(screen.queryByTestId("drop-overlay")).toBeNull()
    fireEvent.dragEnter(target(), { dataTransfer: { types: ["text/plain"] } })
    expect(screen.queryByTestId("drop-overlay")).toBeNull()
  })

  it("keeps the state while the drag moves over what is inside, and drops it when the drag leaves", () => {
    setup()
    const inner = screen.getByTestId("composer-input")
    fireEvent.dragEnter(target(), files(file()))
    fireEvent.dragEnter(inner, files(file()))
    fireEvent.dragLeave(target(), files(file())) // out of the group's own edge, into the box
    expect(screen.getByTestId("drop-overlay")).toBeTruthy()
    fireEvent.dragLeave(inner, files(file()))
    expect(screen.queryByTestId("drop-overlay")).toBeNull()
  })

  it("a drop adds the images at the end of the text and clears the state", async () => {
    const { input, a } = setup()
    fireEvent.change(input(), { target: { value: "see" } })
    fireEvent.dragEnter(target(), files(file()))
    const notPrevented = fireEvent.drop(target(), files(file("a.png"), file("b.png")))
    expect(notPrevented).toBe(false) // the browser does not open the file
    expect(screen.queryByTestId("drop-overlay")).toBeNull()
    expect(input().value).toBe("see [Image #1] [Image #2] ")
    await waitFor(() => expect(a.calls["uploadImage"]).toHaveLength(2))
  })

  it("a drop of files that are not images is refused with the sentence, and the browser does not open it", () => {
    const { input } = setup()
    const notPrevented = fireEvent.drop(target(), files(file("notes.txt", "text/plain")))
    expect(notPrevented).toBe(false)
    expect(error()).toBe(IMAGE_TYPE_MESSAGE)
    expect(input().value).toBe("")
  })

  it("dragged text is left to the box", () => {
    setup()
    const notPrevented = fireEvent.drop(target(), { dataTransfer: { types: ["text/plain"], files: [] } })
    expect(notPrevented).toBe(true)
  })

  it("a disabled composer shows no drop state and takes nothing, and still keeps the browser from opening the file", () => {
    const { a } = setup({ disabledReason: "Disconnected" })
    fireEvent.dragEnter(target(), files(file()))
    expect(screen.queryByTestId("drop-overlay")).toBeNull()
    expect(fireEvent.drop(target(), files(file()))).toBe(false)
    expect(chips()).toHaveLength(0)
    expect(a.calls["uploadImage"]).toBeUndefined()
  })
})

describe("adding with the picker", () => {
  const picker = () => screen.getByTestId("attach-input") as HTMLInputElement

  it("the + button opens a picker of the four types, many at a time", () => {
    setup()
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {})
    const button = screen.getByTestId("attach") as HTMLButtonElement
    expect(button.getAttribute("aria-label")).toBe("Attach images")
    fireEvent.click(button)
    expect(click).toHaveBeenCalledTimes(1)
    expect(picker().accept).toBe("image/png,image/jpeg,image/webp,image/gif")
    expect(picker().multiple).toBe(true)
    expect(picker().type).toBe("file")
  })

  it("what is picked goes through the same add, at the end of the text when the box has not been used, and the same file can be picked again", async () => {
    const { input, a } = setup()
    fireEvent.change(input(), { target: { value: "hello" } })
    await userEvent.upload(picker(), [file("a.png"), file("b.png")])
    expect(input().value).toBe("hello [Image #1] [Image #2] ")
    expect(picker().value).toBe("")
    await waitFor(() => expect(a.calls["uploadImage"]).toHaveLength(2))
  })

  it("a box that has never had a caret takes the image at the end, wherever its selection says", async () => {
    const { input } = setup()
    fireEvent.change(input(), { target: { value: "hello world" } })
    input().setSelectionRange(0, 0) // no focus has put it there
    await userEvent.upload(picker(), file())
    expect(input().value).toBe("hello world [Image #1] ")
  })

  it("adds at the caret once the box has had one, and does not replace what is selected", async () => {
    const { input } = setup()
    fireEvent.change(input(), { target: { value: "one two" } })
    input().focus()
    input().setSelectionRange(0, 3)
    await userEvent.upload(picker(), file())
    expect(input().value).toBe("one [Image #1] two")
  })

  it("a file the checks refuse says why, even when the picker's filter was got round", () => {
    setup()
    fireEvent.change(picker(), { target: { files: [file("x.heic", "image/heic")] } })
    expect(error()).toBe(IMAGE_HEIC_MESSAGE)
  })
})

describe("the checks", () => {
  it("refuse each file with its sentence, in order, and the others in the same add go ahead", async () => {
    const { input, a } = setup()
    pasteFiles(input(), [file("a.png"), file("b.heic", "image/heic"), file("c.txt", "text/plain"), file("big.png", "image/png", 21 * 1024 * 1024), file("d.png")])
    expect(error()).toBe(`${IMAGE_HEIC_MESSAGE} ${IMAGE_TYPE_MESSAGE} big.png is over 20 MB.`)
    expect(input().value).toBe("[Image #1] [Image #2] ")
    await waitFor(() => expect(a.calls["uploadImage"]).toHaveLength(2))
  })

  it("a sixth image is refused, in one add or across adds, and a removed one makes room again", () => {
    const { input } = setup()
    pasteFiles(input(), Array.from({ length: 7 }, (_, i) => file(`${i}.png`)))
    expect(chips()).toHaveLength(5)
    expect(error()).toBe("A message takes at most 5 images.")
    pasteFiles(input(), [file("again.png")])
    expect(chips()).toHaveLength(5)
    expect(error()).toBe("A message takes at most 5 images.")
    fireEvent.click(screen.getAllByTestId("image-chip-remove")[0]!)
    expect(chips()).toHaveLength(4)
    pasteFiles(input(), [file("room.png")])
    expect(chips()).toHaveLength(5)
    expect(error()).toBeNull()
    expect(input().value).toContain("[Image #6]")
  })

  it("an add with nothing wrong clears an older error", () => {
    const { input } = setup()
    pasteFiles(input(), [file("x.txt", "text/plain")])
    expect(error()).toBe(IMAGE_TYPE_MESSAGE)
    pasteFiles(input(), [file()])
    expect(error()).toBeNull()
  })

  it("a disabled composer takes no image from the picker, and its + is off", () => {
    const { input, a } = setup({ disabledReason: "Disconnected" })
    expect((screen.getByTestId("attach") as HTMLButtonElement).disabled).toBe(true)
    pasteFiles(input(), [file()])
    expect(chips()).toHaveLength(0)
    expect(a.calls["uploadImage"]).toBeUndefined()
  })
})

describe("the upload", () => {
  it("shows its progress in the chip, then the chip is ready", async () => {
    const h = held()
    const { input } = setup({}, { uploadImage: h.uploadImage })
    pasteFiles(input(), [file()])
    const chip = () => screen.getByTestId("image-chip")
    expect(chip().getAttribute("data-state")).toBe("uploading")
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("0")
    await waitFor(() => expect(h.ups).toHaveLength(1))
    act(() => h.ups[0]!.progress(0.4))
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("40")
    expect(screen.getByTestId("image-chip-progress").firstElementChild!.getAttribute("style")).toContain("width: 40%")
    await act(async () => h.ups[0]!.ok(imageId(1)))
    expect(chip().getAttribute("data-state")).toBe("ready")
    expect(screen.queryByRole("progressbar")).toBeNull()
  })

  it("Send is off while any upload runs, and Enter does not send either", async () => {
    const h = held()
    const { input, a } = setup({}, { uploadImage: h.uploadImage })
    pasteFiles(input(), [file("a.png"), file("b.png")])
    await waitFor(() => expect(h.ups).toHaveLength(2))
    expect(sendButton().disabled).toBe(true)
    fireEvent.keyDown(input(), { key: "Enter" })
    expect(a.calls["send"]).toBeUndefined()
    await act(async () => h.ups[0]!.ok(imageId(1)))
    expect(sendButton().disabled).toBe(true) // the other is still going
    await act(async () => h.ups[1]!.ok(imageId(2)))
    expect(sendButton().disabled).toBe(false)
  })

  it("an edit made as an upload moves on keeps what the upload said, and the upload keeps the edit", async () => {
    const h = held()
    const { input } = setup({}, { uploadImage: h.uploadImage })
    pasteFiles(input(), [file()])
    await waitFor(() => expect(h.ups).toHaveLength(1))
    // the backend's news and the next keystroke arrive before the page has drawn the news
    h.ups[0]!.progress(0.5)
    fireEvent.change(input(), { target: { value: `${input().value}more` } })
    expect(input().value).toBe("[Image #1] more")
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("50")
    await act(async () => h.ups[0]!.ok(imageId(1)))
    fireEvent.change(input(), { target: { value: `${input().value}!` } })
    expect(screen.getByTestId("image-chip").getAttribute("data-state")).toBe("ready")
  })

  it("an image added as another one's upload moves on does not undo it", async () => {
    const h = held()
    const { input } = setup({}, { uploadImage: h.uploadImage })
    pasteFiles(input(), [file("a.png")])
    await waitFor(() => expect(h.ups).toHaveLength(1))
    h.ups[0]!.progress(0.7)
    pasteFiles(input(), [file("b.png")])
    expect(screen.getAllByRole("progressbar").map((p) => p.getAttribute("aria-valuenow"))).toEqual(["70", "0"])
  })

  it("a failed upload takes its chip and its marker away and shows the backend's sentence; the others stay", async () => {
    const h = held()
    const { input } = setup({}, { uploadImage: h.uploadImage })
    pasteFiles(input(), [file("a.png"), file("b.png")])
    await waitFor(() => expect(h.ups).toHaveLength(2))
    await act(async () => h.ups[0]!.fail("This image is over 20 MB."))
    expect(chipLabels()).toEqual(["Image #2 · b.png"])
    expect(input().value).toBe("[Image #2] ")
    expect(error()).toBe("This image is over 20 MB.")
    await act(async () => h.ups[1]!.ok(imageId(2)))
    expect(sendButton().disabled).toBe(false)
  })

  it("a failed upload when it was the only thing in the box leaves an empty box that starts counting again", async () => {
    const h = held()
    const { input } = setup({}, { uploadImage: h.uploadImage })
    pasteFiles(input(), [file()])
    await waitFor(() => expect(h.ups).toHaveLength(1))
    await act(async () => h.ups[0]!.fail("Cannot reach the backend."))
    expect(input().value).toBe("")
    pasteFiles(input(), [file()])
    expect(input().value).toBe("[Image #1] ")
  })

  it("is not told of an image that is no longer in the draft: it was sent, or the box was cleared", async () => {
    const h = held()
    const { input } = setup({}, { uploadImage: h.uploadImage })
    pasteFiles(input(), [file()])
    await waitFor(() => expect(h.ups).toHaveLength(1))
    fireEvent.change(input(), { target: { value: "" } })
    expect(chips()).toHaveLength(0)
    await act(async () => h.ups[0]!.fail("This image is over 20 MB."))
    expect(error()).toBeNull()
    // and its late answer does not land on the image that now has its number
    pasteFiles(input(), [file("new.png")])
    await waitFor(() => expect(h.ups).toHaveLength(2))
    await act(async () => h.ups[0]!.ok(imageId(9)))
    expect(screen.getByTestId("image-chip").getAttribute("data-state")).toBe("uploading")
  })

  it("is finished into the draft while the composer is away, and the chip is ready when it is back", async () => {
    const h = held()
    const first = setup({}, { uploadImage: h.uploadImage })
    pasteFiles(first.input(), [file()])
    await waitFor(() => expect(h.ups).toHaveLength(1))
    first.view.unmount()
    await act(async () => h.ups[0]!.ok(imageId(1)))
    const again = setup({ actions: first.a })
    expect(again.input().value).toBe("[Image #1] ")
    expect(screen.getByTestId("image-chip").getAttribute("data-state")).toBe("ready")
    expect(sendButton().disabled).toBe(false)
  })

  it("an upload that fails while the composer is away takes its image out of the draft, and says why when the composer is back", async () => {
    const h = held()
    const first = setup({}, { uploadImage: h.uploadImage })
    pasteFiles(first.input(), [file()])
    await waitFor(() => expect(h.ups).toHaveLength(1))
    first.view.unmount()
    await act(async () => h.ups[0]!.fail("This image is over 20 MB."))
    const again = setup({ actions: first.a })
    expect(again.input().value).toBe("")
    expect(chips()).toHaveLength(0)
    expect(error()).toBe("This image is over 20 MB.")
    // it is said once: the next time the composer comes back it is not there again
    again.view.unmount()
    setup({ actions: first.a })
    expect(error()).toBeNull()
  })

  it("several that fail while it is away are all said, each sentence once; and only to the draft they belong to", async () => {
    const h = held()
    const first = setup({}, { uploadImage: h.uploadImage })
    pasteFiles(first.input(), [file("a.png"), file("b.png"), file("c.png")])
    await waitFor(() => expect(h.ups).toHaveLength(3))
    first.view.unmount()
    await act(async () => h.ups[0]!.fail("Cannot reach the backend."))
    await act(async () => h.ups[1]!.fail("Images are off: there is no folder for them."))
    await act(async () => h.ups[2]!.fail("Cannot reach the backend."))
    const other = setup({ draftKey: "t2" })
    expect(error()).toBeNull()
    other.view.unmount()
    const again = setup({ actions: first.a })
    expect(again.input().value).toBe("")
    expect(error()).toBe("Cannot reach the backend. Images are off: there is no folder for them.")
  })

  it("what the page forgets (clearDrafts) it does not say later", async () => {
    const h = held()
    const first = setup({}, { uploadImage: h.uploadImage })
    pasteFiles(first.input(), [file()])
    await waitFor(() => expect(h.ups).toHaveLength(1))
    first.view.unmount()
    await act(async () => h.ups[0]!.fail("Cannot reach the backend."))
    clearDrafts()
    setup({ actions: first.a })
    expect(error()).toBeNull()
  })

  it("a failure that arrives while it is on screen is said at once, and nothing is left for a later visit", async () => {
    const h = held()
    const first = setup({}, { uploadImage: h.uploadImage })
    pasteFiles(first.input(), [file()])
    await waitFor(() => expect(h.ups).toHaveLength(1))
    await act(async () => h.ups[0]!.fail("Cannot reach the backend."))
    expect(error()).toBe("Cannot reach the backend.")
    first.view.unmount()
    setup({ actions: first.a })
    expect(error()).toBeNull()
  })

  it("one for an image that was removed while it went up is not said, away or not", async () => {
    const h = held()
    const first = setup({}, { uploadImage: h.uploadImage })
    pasteFiles(first.input(), [file()])
    await waitFor(() => expect(h.ups).toHaveLength(1))
    fireEvent.click(screen.getByTestId("image-chip-remove"))
    first.view.unmount()
    await act(async () => h.ups[0]!.fail("nope"))
    setup({ actions: first.a })
    expect(error()).toBeNull()
  })

  it("the chip's thumbnail is the file as it was picked, and its URL is let go of when the image is gone for good", async () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL")
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValueOnce("blob:one").mockReturnValueOnce("blob:two")
    const h = held()
    const { input } = setup({}, { uploadImage: h.uploadImage })
    pasteFiles(input(), [file("a.png"), file("b.png")])
    expect(create).toHaveBeenCalledTimes(2)
    expect(screen.getAllByTestId("image-chip-thumb").map((i) => i.getAttribute("src"))).toEqual(["blob:one", "blob:two"])
    await waitFor(() => expect(h.ups).toHaveLength(2))
    await act(async () => h.ups[0]!.fail("x"))
    expect(revoke).toHaveBeenCalledWith("blob:one")
    expect(revoke).not.toHaveBeenCalledWith("blob:two")
    fireEvent.change(input(), { target: { value: "" } })
    expect(revoke).toHaveBeenCalledWith("blob:two")
  })
})

describe("sending with images", () => {
  it("a message with an image sends the text with its marker and the {n, id}, and empties the box", async () => {
    const { input, a } = setup()
    await userEvent.type(input(), "what is this? ")
    pasteFiles(input(), [file()])
    await settle()
    fireEvent.click(sendButton())
    await waitFor(() => expect(a.calls["send"]).toHaveLength(1))
    expect(a.calls["send"]![0]).toEqual(["what is this? [Image #1]", [{ n: 1, id: imageId(1) }]])
    await waitFor(() => expect(input().value).toBe(""))
    expect(chips()).toHaveLength(0)
  })

  it("two images in the middle of a sentence go in the order of their markers", async () => {
    const { input, a } = setup()
    await userEvent.type(input(), "compare")
    pasteFiles(input(), [file("a.png")])
    await userEvent.type(input(), "with")
    pasteFiles(input(), [file("b.png")])
    await userEvent.type(input(), "please")
    expect(input().value).toBe("compare [Image #1] with [Image #2] please")
    await settle()
    await userEvent.keyboard("{Enter}")
    await waitFor(() => expect(a.calls["send"]).toHaveLength(1))
    expect(a.calls["send"]![0]).toEqual(["compare [Image #1] with [Image #2] please", [{ n: 1, id: imageId(1) }, { n: 2, id: imageId(2) }]])
  })

  it("an image alone is a message: Send is on with only a marker in the box", async () => {
    const { input, a } = setup()
    expect(sendButton().disabled).toBe(true)
    pasteFiles(input(), [file()])
    await settle()
    expect(sendButton().disabled).toBe(false)
    fireEvent.click(sendButton())
    await waitFor(() => expect(a.calls["send"]).toHaveLength(1))
    expect(a.calls["send"]![0]).toEqual(["[Image #1]", [{ n: 1, id: imageId(1) }]])
  })

  it("a message with no images is sent as it always was: the text alone", async () => {
    const { input, a } = setup()
    await userEvent.type(input(), "hello{Enter}")
    await waitFor(() => expect(a.calls["send"]).toHaveLength(1))
    expect(a.calls["send"]![0]).toEqual(["hello"])
  })

  it("an image whose marker was removed is not sent, and its number is not given again", async () => {
    const { input, a } = setup()
    await userEvent.type(input(), "hi ")
    pasteFiles(input(), [file("a.png")])
    pasteFiles(input(), [file("b.png")])
    await settle()
    fireEvent.click(screen.getAllByTestId("image-chip-remove")[0]!)
    expect(input().value).toBe("hi [Image #2] ")
    fireEvent.click(sendButton())
    await waitFor(() => expect(a.calls["send"]).toHaveLength(1))
    expect(a.calls["send"]![0]).toEqual(["hi [Image #2]", [{ n: 2, id: imageId(2) }]])
  })

  it("a failed send keeps the text, the chips and the ids, and says why; sending again is the same send", async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error("Image #1 has expired. Remove it and attach it again.")).mockResolvedValue(undefined)
    const { input } = setup({}, { send })
    pasteFiles(input(), [file()])
    await settle()
    fireEvent.click(sendButton())
    await waitFor(() => expect(error()).toBe("Image #1 has expired. Remove it and attach it again."))
    expect(input().value).toBe("[Image #1] ")
    expect(chips()).toHaveLength(1)
    fireEvent.click(sendButton())
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
    await waitFor(() => expect(input().value).toBe(""))
  })

  it("numbers start again after a send", async () => {
    const { input } = setup()
    pasteFiles(input(), [file()])
    await settle()
    fireEvent.click(sendButton())
    await waitFor(() => expect(input().value).toBe(""))
    pasteFiles(input(), [file()])
    expect(input().value).toBe("[Image #1] ")
  })

  it("the URLs of what was sent are let go of", async () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL")
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:sent")
    const { input } = setup()
    pasteFiles(input(), [file()])
    await settle()
    fireEvent.click(sendButton())
    await waitFor(() => expect(input().value).toBe(""))
    expect(revoke).toHaveBeenCalledWith("blob:sent")
  })

  it("a marker that came back for a sixth image is refused at the send, with the same sentence, and nothing is sent", async () => {
    const { input, a } = setup()
    pasteFiles(input(), Array.from({ length: 5 }, (_, i) => file(`${i}.png`)))
    await settle()
    fireEvent.click(screen.getAllByTestId("image-chip-remove")[0]!) // #1 hidden
    pasteFiles(input(), [file("six.png")]) // #6: five again
    await settle()
    fireEvent.change(input(), { target: { value: `${input().value}[Image #1]` } }) // #1 comes back
    expect(chips()).toHaveLength(6)
    fireEvent.click(sendButton())
    expect(error()).toBe("A message takes at most 5 images.")
    expect(a.calls["send"]).toBeUndefined()
  })

  it("a message over the limit counts its markers, not the paths the backend will write", async () => {
    const { input, a } = setup()
    pasteFiles(input(), [file()])
    await settle()
    fireEvent.change(input(), { target: { value: `${"x".repeat(99_000)} ${input().value}` } })
    fireEvent.click(sendButton())
    await waitFor(() => expect(a.calls["send"]).toHaveLength(1))
  })
})

describe("taking an image out", () => {
  it("the chip's remove cuts the marker and one space with it, and the upload is left to the sweep", async () => {
    const { input, a } = setup()
    await userEvent.type(input(), "look")
    pasteFiles(input(), [file()])
    await userEvent.type(input(), "here")
    expect(input().value).toBe("look [Image #1] here")
    await settle()
    fireEvent.click(screen.getByTestId("image-chip-remove"))
    expect(input().value).toBe("look here")
    expect(chips()).toHaveLength(0)
    expect(a.calls["uploadImage"]).toHaveLength(1) // nothing asked of the backend: the sweep deletes it
    expect(a.calls).not.toHaveProperty("deleteImage")
  })

  it("remove is named for its image", () => {
    const { input } = setup()
    pasteFiles(input(), [file("a.png"), file("b.png")])
    expect(screen.getAllByTestId("image-chip-remove").map((b) => b.getAttribute("aria-label"))).toEqual(["Remove Image #1", "Remove Image #2"])
  })

  it("deleting the marker with Backspace takes the whole marker and drops the chip", async () => {
    const { input } = setup()
    pasteFiles(input(), [file()])
    input().focus()
    input().setSelectionRange(10, 10) // right after "[Image #1]"
    await userEvent.keyboard("{Backspace}")
    expect(input().value).toBe(" ")
    expect(chips()).toHaveLength(0)
  })

  it("deleting the marker by selecting it also drops the chip, and typing it back brings it back", async () => {
    const { input } = setup()
    await userEvent.type(input(), "a")
    pasteFiles(input(), [file()])
    await settle()
    const cut = input().value.replace("[Image #1]", "")
    fireEvent.change(input(), { target: { value: cut } })
    expect(chips()).toHaveLength(0)
    fireEvent.change(input(), { target: { value: `${cut}[Image #1]` } })
    expect(chips()).toHaveLength(1)
    expect(chips()[0]!.getAttribute("data-state")).toBe("ready")
  })

  it("emptying the box takes every chip and starts the numbers again", async () => {
    const { input } = setup()
    pasteFiles(input(), [file("a.png"), file("b.png")])
    fireEvent.change(input(), { target: { value: "" } })
    expect(chips()).toHaveLength(0)
    pasteFiles(input(), [file()])
    expect(input().value).toBe("[Image #1] ")
  })
})

describe("the chip row", () => {
  it("has images and pastes together in the order of their tokens, with Remove on each", async () => {
    const { input } = setup()
    await userEvent.click(input())
    await userEvent.paste(Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n"))
    pasteFiles(input(), [file("a.png")])
    const row = screen.getByTestId("paste-chips")
    expect(within(row).getAllByTestId(/^(paste|image)-chip$/).map((c) => c.getAttribute("data-testid"))).toEqual(["paste-chip", "image-chip"])
    await userEvent.paste(Array.from({ length: 13 }, (_, i) => `row ${i}`).join("\n"))
    expect(within(row).getAllByTestId(/^(paste|image)-chip$/).map((c) => c.getAttribute("data-testid"))).toEqual(["paste-chip", "image-chip", "paste-chip"])
  })

  it("pastes and images count apart: paste #1 and Image #1 stay two chips, and removing one leaves the other", async () => {
    const { input } = setup()
    await userEvent.click(input())
    await userEvent.paste(Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n"))
    pasteFiles(input(), [file()])
    await settle()
    fireEvent.click(screen.getByTestId("image-chip-remove"))
    expect(screen.getAllByTestId("paste-chip")).toHaveLength(1)
    expect(chips()).toHaveLength(0)
  })

  it("a pasted text and an image in one message: the text is sent in full, the image by its marker", async () => {
    const { input, a } = setup()
    const long = Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n")
    await userEvent.click(input())
    await userEvent.paste(long)
    pasteFiles(input(), [file()])
    await settle()
    fireEvent.click(sendButton())
    await waitFor(() => expect(a.calls["send"]).toHaveLength(1))
    expect(a.calls["send"]![0]).toEqual([`${long} [Image #1]`, [{ n: 1, id: imageId(1) }]])
  })
})

describe("the viewer from a chip in the composer", () => {
  it("a tap on the chip opens the picture as it was picked, with its number and name, while it is still going up too", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:picked")
    const h = held()
    const { input } = setup({}, { uploadImage: h.uploadImage })
    pasteFiles(input(), [file("screen shot.png")])
    await waitFor(() => expect(h.ups).toHaveLength(1))
    fireEvent.click(screen.getByTestId("image-chip-open"))
    const viewer = screen.getByTestId("image-viewer")
    expect(within(viewer).getByTestId("image-viewer-title").textContent).toBe("Image #1")
    expect(viewer.textContent).toContain("screen shot.png")
    expect((within(viewer).getByTestId("image-viewer-image") as HTMLImageElement).getAttribute("src")).toBe("blob:picked")
    fireEvent.click(within(viewer).getByRole("button", { name: "Close" }))
    await waitFor(() => expect(screen.queryByTestId("image-viewer")).toBeNull())
    expect(chips()).toHaveLength(1) // closing is not removing
    expect(input().value).toBe("[Image #1] ")
  })

  it("a picture that will not show says so, and asks the backend nothing: it is a file of this page, not an upload", () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
    const { input } = setup()
    pasteFiles(input(), [file()])
    fireEvent.click(screen.getByTestId("image-chip-open"))
    fireEvent.error(screen.getByTestId("image-viewer-image"))
    expect(screen.getByTestId("image-viewer-gone").textContent).toBe("This image could not be loaded.")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("Remove is still its own button, and the viewer is not the thing that removes", () => {
    const { input } = setup()
    pasteFiles(input(), [file()])
    expect(screen.getByTestId("image-chip-open").getAttribute("aria-label")).toBeNull()
    fireEvent.click(screen.getByTestId("image-chip-remove"))
    expect(chips()).toHaveLength(0)
    expect(screen.queryByTestId("image-viewer")).toBeNull()
  })

  it("opens for a chip while the composer is off: looking at a picture changes nothing", () => {
    const { input, view, props } = setup()
    pasteFiles(input(), [file()])
    view.rerender(<Composer {...props} disabledReason="Disconnected." />)
    expect(input().disabled).toBe(true)
    expect((screen.getByTestId("image-chip-remove") as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByTestId("image-chip-open"))
    expect(screen.getByTestId("image-viewer-title").textContent).toBe("Image #1")
  })
})

describe("drafts", () => {
  it("an image stays with its agent's draft when the composer goes away and comes back", async () => {
    const first = setup()
    pasteFiles(first.input(), [file()])
    await settle()
    first.view.unmount()
    const again = setup({ actions: first.a })
    expect(again.input().value).toBe("[Image #1] ")
    expect(chips()).toHaveLength(1)
    fireEvent.click(sendButton())
    await waitFor(() => expect(first.a.calls["send"]).toHaveLength(1))
    expect(first.a.calls["send"]![0]).toEqual(["[Image #1]", [{ n: 1, id: imageId(1) }]])
  })

  it("another agent's draft has its own images and its own numbers", () => {
    const one = setup({ draftKey: "t1" })
    pasteFiles(one.input(), [file()])
    one.view.unmount()
    const two = setup({ draftKey: "t2" })
    expect(two.input().value).toBe("")
    pasteFiles(two.input(), [file()])
    expect(two.input().value).toBe("[Image #1] ")
  })
})

describe("a model that cannot see images (DEV-47)", () => {
  const warning = () => screen.queryByTestId("composer-model-warning")
  const blind = (current = "p/b") => ({ ...fullCaps, models: { ...fullCaps.models!, current } })
  const SENTENCE = "Model B can't see images. They'll be sent as file paths, and the agent may not be able to open them."

  it("is one line above the box, exactly the sentence with the model's name, once there is an image", async () => {
    const { input } = setup({ capabilities: blind() })
    expect(warning()).toBeNull()
    pasteFiles(input(), [file()])
    await settle()
    expect(warning()?.textContent).toBe(SENTENCE)
    const composer = screen.getByTestId("composer")
    const group = composer.querySelector("[data-slot=input-group]")!
    expect(warning()!.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy() // above the input
  })

  it("is there while the image uploads, and goes with the last image: removed, or its marker deleted from the text", async () => {
    const { ups, uploadImage } = held()
    const { input } = setup({ capabilities: blind() }, { uploadImage })
    pasteFiles(input(), [file()])
    expect(warning()?.textContent).toBe(SENTENCE)
    await waitFor(() => expect(ups).toHaveLength(1))
    ups[0]!.ok(imageId(1))
    await settle()
    fireEvent.click(screen.getByTestId("image-chip-remove"))
    expect(warning()).toBeNull()
    pasteFiles(input(), [file("b.png")])
    await settle()
    expect(warning()).not.toBeNull()
    fireEvent.change(input(), { target: { value: "no marker now" } })
    expect(warning()).toBeNull()
  })

  it("is not there for a model that sees images, or one it is not known about (an older pi-live), or no current model, or no model list", async () => {
    for (const capabilities of [
      fullCaps,
      { ...fullCaps, models: { list: [{ id: "p/b", name: "Model B", reasoning: false, images: null }], current: "p/b" } },
      blind("p/none"),
      { ...fullCaps, models: { ...fullCaps.models!, current: null } },
      noCaps,
    ]) {
      clearDrafts()
      const { input, view } = setup({ capabilities })
      pasteFiles(input(), [file()])
      await settle()
      expect(warning()).toBeNull()
      view.unmount()
    }
  })

  it("follows the model: a change to a text-only model shows it, a change back takes it away", async () => {
    const { input, view, props } = setup({ capabilities: fullCaps })
    pasteFiles(input(), [file()])
    await settle()
    expect(warning()).toBeNull()
    view.rerender(<Composer {...props} capabilities={blind()} />)
    expect(warning()?.textContent).toBe(SENTENCE)
    view.rerender(<Composer {...props} capabilities={fullCaps} />)
    expect(warning()).toBeNull()
  })

  it("is a warning only: Send stays on and the message goes with its images", async () => {
    const { input, a } = setup({ capabilities: blind() })
    pasteFiles(input(), [file()])
    await settle()
    expect(sendButton().disabled).toBe(false)
    fireEvent.click(sendButton())
    await waitFor(() => expect(a.calls["send"]).toHaveLength(1))
    expect(a.calls["send"]![0]).toEqual(["[Image #1]", [{ n: 1, id: imageId(1) }]])
    expect(warning()).toBeNull() // the draft is empty
  })

  it("does not take the box's place for a message with no image: text alone never warns", () => {
    const { input } = setup({ capabilities: blind() })
    fireEvent.change(input(), { target: { value: "just words" } })
    expect(warning()).toBeNull()
  })
})
