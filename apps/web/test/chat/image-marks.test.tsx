// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ImageRef, PendingMessage, Row } from "@herdr-web/agents/rows"
import { PendingList } from "@/components/chat/chat-view"
import { RowView } from "@/components/chat/rows"
import { forgetGone, imageUrl } from "@/lib/chat/image-view"
import { imageId, user } from "./helpers"

const NOW = Date.UTC(2026, 10, 28, 12, 0, 0)
const HOUR = 3_600_000
const ref = (n: number, expiresAt: number | null = NOW + 24 * HOUR): ImageRef => ({ n, id: imageId(n), expiresAt })
const row = (text: string, imageIds?: ImageRef[], images = 0): Row => ({ ...(user("u1", text) as Extract<Row, { kind: "user" }>), images, ...(imageIds ? { imageIds } : {}) })
const show = (r: Row) => render(<RowView row={r} end={false} fullResult={async () => ""} />)
const marks = () => screen.queryAllByTestId("image-mark")

beforeEach(() => {
  forgetGone()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("the chips in a user's bubble", () => {
  it("each marker that has an entry is a chip in the run of the text, with an icon and its label; the text around it is as written", () => {
    show(row("look at [Image #1] and then\n[Image #2], please", [ref(1), ref(2)], 2))
    const bubble = screen.getByTestId("row-user").querySelector("[data-slot=bubble-content]")!
    expect(bubble.textContent).toBe("look at Image #1 and then\nImage #2, please")
    expect(marks().map((m) => [m.getAttribute("data-n"), m.getAttribute("data-state"), m.textContent])).toEqual([
      ["1", "ready", "Image #1"],
      ["2", "ready", "Image #2"],
    ])
    expect(marks()[0]!.querySelector("svg")).toBeTruthy()
    expect(marks()[0]!.querySelector("img")).toBeNull() // no thumbnails
    expect(marks()[0]!.parentElement).toBe(bubble)
  })

  it("a marker with no entry stays text, and a message with no entries is the text", () => {
    show(row("[Image #1] [Image #2]", [ref(2)]))
    expect(marks().map((m) => m.textContent)).toEqual(["Image #2"])
    expect(screen.getByTestId("row-user").textContent).toContain("[Image #1] ")
    document.body.innerHTML = ""
    show(row("[Image #1] stays", undefined))
    expect(marks()).toHaveLength(0)
    expect(screen.getByText("[Image #1] stays")).toBeTruthy()
  })

  it("a bubble of one chip alone is a message with only a picture", () => {
    show(row("[Image #1]", [ref(1)], 1))
    expect(marks()).toHaveLength(1)
  })

  it("the line that counts the images stays", () => {
    show(row("[Image #1] [Image #2]", [ref(1), ref(2)], 2))
    expect(screen.getByText("2 images attached")).toBeTruthy()
  })

  it("a chip is expired when the row has no expiry for it (the file is gone), or the lifetime is over by this page's clock; muted, still a button", () => {
    show(row("[Image #1] [Image #2] [Image #3] [Image #4]", [ref(1, null), ref(2, NOW - 1), ref(3, NOW), ref(4, NOW + 1)]))
    expect(marks().map((m) => [m.getAttribute("data-state"), m.textContent])).toEqual([
      ["expired", "Image #1 · expired"],
      ["expired", "Image #2 · expired"],
      ["expired", "Image #3 · expired"],
      ["ready", "Image #4"],
    ])
    expect(marks()[0]!.className).toContain("text-muted-foreground")
    expect(marks()[3]!.className).not.toContain("text-muted-foreground")
    expect(marks()[0]!.tagName).toBe("BUTTON")
  })

  it("a row that comes again after the lifetime is over is judged by the clock then: no rebuilt row is needed", () => {
    const r = row("[Image #1]", [ref(1, NOW + 2 * HOUR)])
    const view = show(r)
    expect(marks()[0]!.getAttribute("data-state")).toBe("ready")
    vi.setSystemTime(NOW + 3 * HOUR)
    view.rerender(<RowView row={{ ...r }} end={false} fullResult={async () => ""} />)
    expect(marks()[0]!.getAttribute("data-state")).toBe("expired")
  })
})

describe("the viewer", () => {
  it("a tap opens it: the picture from the backend, labelled with the chip's number, with Close", () => {
    show(row("see [Image #2]", [ref(2)]))
    expect(screen.queryByTestId("image-viewer")).toBeNull()
    fireEvent.click(marks()[0]!)
    const viewer = screen.getByTestId("image-viewer")
    expect(within(viewer).getByTestId("image-viewer-title").textContent).toBe("Image #2")
    const image = within(viewer).getByTestId("image-viewer-image") as HTMLImageElement
    expect(image.getAttribute("src")).toBe(imageUrl(imageId(2)))
    expect(image.getAttribute("alt")).toBe("Image #2")
    fireEvent.click(within(viewer).getByRole("button", { name: "Close" }))
    return waitFor(() => expect(screen.queryByTestId("image-viewer")).toBeNull())
  })

  it("Esc closes it, and the key does not go on to the approval card, which listens on the page", async () => {
    show(row("[Image #1]", [ref(1)]))
    fireEvent.click(marks()[0]!)
    const viewer = screen.getByTestId("image-viewer")
    const stopped = !fireEvent.keyDown(viewer, { key: "Escape" })
    expect(stopped).toBe(true)
    await waitFor(() => expect(screen.queryByTestId("image-viewer")).toBeNull())
  })

  it("⌘+Return and Ctrl+Return belong to the viewer: the approval card, which listens on the whole page for them, does not get them", () => {
    show(row("[Image #1]", [ref(1)]))
    fireEvent.click(marks()[0]!)
    const viewer = screen.getByTestId("image-viewer")
    expect(fireEvent.keyDown(viewer, { key: "Enter", metaKey: true })).toBe(false)
    expect(fireEvent.keyDown(viewer, { key: "Enter", ctrlKey: true })).toBe(false)
    expect(fireEvent.keyDown(viewer, { key: "Enter" })).toBe(true) // a plain Return is nobody's
    expect(fireEvent.keyDown(viewer, { key: "a", metaKey: true })).toBe(true)
  })

  it("an expired chip's viewer says so, and asks the backend for nothing", () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
    show(row("[Image #1]", [ref(1, null)]))
    fireEvent.click(marks()[0]!)
    const viewer = screen.getByTestId("image-viewer")
    expect(within(viewer).getByTestId("image-viewer-gone").textContent).toBe("This image has expired.")
    expect(within(viewer).queryByTestId("image-viewer-image")).toBeNull()
    expect(within(viewer).getByTestId("image-viewer-title").textContent).toBe("Image #1")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("a picture the backend answers 404 for is expired: the viewer says so and every chip of that picture goes muted", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ error: "This image has expired." }), { status: 404 }))
    show(row("[Image #1] and [Image #2] and [Image #1] again", [ref(1), ref(2)]))
    fireEvent.click(marks()[0]!)
    fireEvent.error(screen.getByTestId("image-viewer-image"))
    await waitFor(() => expect(screen.getByTestId("image-viewer-gone").textContent).toBe("This image has expired."))
    expect(screen.queryByTestId("image-viewer-image")).toBeNull()
    expect(marks().map((m) => m.getAttribute("data-state"))).toEqual(["expired", "ready", "expired"])
    expect(fetch).toHaveBeenCalledWith(imageUrl(imageId(1)), { credentials: "include" })
  })

  it("a picture that fails for another reason says so, and does not make it expired", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 500 }))
    show(row("[Image #1]", [ref(1)]))
    fireEvent.click(marks()[0]!)
    fireEvent.error(screen.getByTestId("image-viewer-image"))
    await waitFor(() => expect(screen.getByTestId("image-viewer-gone").textContent).toBe("This image could not be loaded."))
    expect(marks()[0]!.getAttribute("data-state")).toBe("ready")
  })

  it("is opened again fresh the next time", async () => {
    show(row("[Image #1]", [ref(1)]))
    fireEvent.click(marks()[0]!)
    fireEvent.click(screen.getByTestId("image-viewer-close"))
    await waitFor(() => expect(screen.queryByTestId("image-viewer")).toBeNull())
    fireEvent.click(marks()[0]!)
    expect(screen.getByTestId("image-viewer-image")).toBeTruthy()
  })
})

describe("pending messages", () => {
  const pending = (text: string, imageIds?: ImageRef[]): PendingMessage => ({ id: "p1", text, mode: "steer", ...(imageIds ? { imageIds } : {}) })

  it("show their markers as chips too, and open the viewer", () => {
    render(<PendingList pending={[pending("and this [Image #1]", [ref(1)]), { ...pending("no images"), id: "p2" }]} />)
    const [first, second] = screen.getAllByTestId("pending-message")
    expect(within(first!).getByTestId("image-mark").textContent).toBe("Image #1")
    expect(within(second!).queryByTestId("image-mark")).toBeNull()
    expect(within(second!).getByText("no images")).toBeTruthy()
    fireEvent.click(within(first!).getByTestId("image-mark"))
    expect(screen.getByTestId("image-viewer-title").textContent).toBe("Image #1")
  })

  it("one whose picture is already gone is muted", () => {
    render(<PendingList pending={[pending("[Image #1]", [ref(1, null)])]} />)
    expect(screen.getByTestId("image-mark").textContent).toBe("Image #1 · expired")
    act(() => {})
  })
})
