// @vitest-environment jsdom
// DEV-47: a message that went to pi with its images inside shows the same chips and viewer as one sent by file, from the session file.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ImageRef, InlineImage, Row } from "@herdr-web/agents/rows"
import { PendingList } from "@/components/chat/chat-view"
import { RowView } from "@/components/chat/rows"
import { ThreadStoreContext } from "@/components/chat/tools/context"
import { forgetGone, imageUrl, inlineImageUrl, NOT_LOADED } from "@/lib/chat/image-view"
import { ThreadStore } from "@/lib/chat/thread-store"
import { identity, imageId, snapshot, user } from "./helpers"

const NOW = Date.UTC(2026, 10, 28, 12, 0, 0)
const row = (text: string, inlineImages: InlineImage[] | undefined, over: Partial<Extract<Row, { kind: "user" }>> = {}): Row => ({
  ...(user("u1", text) as Extract<Row, { kind: "user" }>),
  images: inlineImages?.length ?? 0,
  ...(inlineImages && { inlineImages }),
  ...over,
})
const show = (r: Row, terminalId = "t1") =>
  render(
    <ThreadStoreContext.Provider value={new ThreadStore(snapshot([r], { identity: { ...identity, terminalId } }))}>
      <RowView row={r} end={false} fullResult={async () => ""} />
    </ThreadStoreContext.Provider>,
  )
const marks = () => screen.queryAllByTestId("image-mark")
const src = (terminal: string, rowId: string, index: number) => inlineImageUrl(terminal, rowId, index)

beforeEach(() => {
  forgetGone()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("inlineImageUrl", () => {
  it("is the backend, then the thread's terminal, the row and the block, with the row id made safe for a path", () => {
    expect(inlineImageUrl("t7", "u1", 0, "http://b")).toBe("http://b/api/chat/t7/rows/u1/images/0")
    expect(inlineImageUrl("t7", "a/b c", 2, "http://b")).toBe("http://b/api/chat/t7/rows/a%2Fb%20c/images/2")
  })
})

describe("the chips of a message that went inside", () => {
  it("is a chip for each marker of inlineImages, in the text, with the same look as a file chip", () => {
    show(row("look at [Image #2] and [Image #1], please", [{ n: 2, index: 1 }, { n: 1, index: 0 }]))
    const bubble = screen.getByTestId("row-user").querySelector("[data-slot=bubble-content]")!
    expect(bubble.textContent).toBe("look at Image #2 and Image #1, please")
    expect(marks().map((m) => [m.getAttribute("data-n"), m.getAttribute("data-state"), m.textContent])).toEqual([
      ["2", "ready", "Image #2"],
      ["1", "ready", "Image #1"],
    ])
    expect(marks()[0]!.querySelector("svg")).toBeTruthy()
    expect(marks()[0]!.querySelector("img")).toBeNull()
    expect(marks()[0]!.parentElement).toBe(bubble)
  })

  it("is never expired: there is no lifetime to read, and a row that carries no expiry is not read as gone", () => {
    show(row("[Image #1]", [{ n: 1, index: 0 }]))
    expect(marks()[0]!.getAttribute("data-state")).toBe("ready")
    expect(marks()[0]!.className).not.toContain("text-muted-foreground")
  })

  it("a marker that is not in inlineImages stays text", () => {
    show(row("[Image #1] and [Image #2]", [{ n: 1, index: 0 }]))
    expect(marks().map((m) => m.textContent)).toEqual(["Image #1"])
    expect(screen.getByTestId("row-user").textContent).toContain("and [Image #2]")
  })

  it("a row with no inlineImages shows its markers as plain text, with the images counted under it", () => {
    show(row("[Image #1] [Image #2]", undefined, { images: 1 }))
    expect(marks()).toHaveLength(0)
    expect(screen.getByText("[Image #1] [Image #2]")).toBeTruthy()
    expect(screen.getByText("1 image attached")).toBeTruthy()
  })

  it("has no line that counts the images, since every picture has its chip", () => {
    show(row("[Image #1] [Image #2]", [{ n: 1, index: 0 }, { n: 2, index: 1 }]))
    expect(marks()).toHaveLength(2)
    expect(screen.queryByText(/images? attached/)).toBeNull()
  })

  it("a message with no pictures has no line either", () => {
    show(row("hello", undefined))
    expect(screen.queryByText(/attached/)).toBeNull()
  })

  it("a message with a picture and no chip for it (pi dropped one, or it came from the terminal) keeps the line", () => {
    show(row("[Image #1] and [Image #2]", undefined, { images: 1 }))
    expect(marks()).toHaveLength(0)
    expect(screen.getByText("1 image attached")).toBeTruthy()
  })

  it("is plain text where there is no thread to say which terminal it is of", () => {
    render(<RowView row={row("[Image #1]", [{ n: 1, index: 0 }])} end={false} fullResult={async () => ""} />)
    expect(marks()).toHaveLength(0)
  })

  it("a number that is in both inlineImages and imageIds is the inline one", () => {
    const both: ImageRef = { n: 1, id: imageId(1), expiresAt: null }
    show(row("[Image #1] [Image #2]", [{ n: 1, index: 0 }], { imageIds: [both, { n: 2, id: imageId(2), expiresAt: NOW + 1000 }] }))
    expect(marks().map((m) => [m.getAttribute("data-n"), m.getAttribute("data-state")])).toEqual([
      ["1", "ready"], // the file one would be expired: its expiry is null
      ["2", "ready"],
    ])
    fireEvent.click(marks()[0]!)
    expect(screen.getByTestId("image-viewer-image").getAttribute("src")).toBe(src("t1", "u1", 0))
  })
})

describe("the viewer of a message that went inside", () => {
  it("opens the picture from the session file by the block: the terminal, the row, the index of the marker's block", () => {
    show(row("[Image #2] then [Image #1]", [{ n: 2, index: 1 }, { n: 1, index: 0 }]), "t9")
    fireEvent.click(marks()[0]!)
    const viewer = screen.getByTestId("image-viewer")
    expect(within(viewer).getByTestId("image-viewer-title").textContent).toBe("Image #2")
    expect(within(viewer).getByTestId("image-viewer-image").getAttribute("src")).toBe(src("t9", "u1", 1))
    fireEvent.click(within(viewer).getByRole("button", { name: "Close" }))
  })

  it("the second chip is the first block's picture", async () => {
    show(row("[Image #2] then [Image #1]", [{ n: 2, index: 1 }, { n: 1, index: 0 }]))
    fireEvent.click(marks()[1]!)
    expect(screen.getByTestId("image-viewer-image").getAttribute("src")).toBe(src("t1", "u1", 0))
  })

  it("is not the file's address: the picture is not in the bridge's image folder", () => {
    show(row("[Image #1]", [{ n: 1, index: 0 }]))
    fireEvent.click(marks()[0]!)
    expect(screen.getByTestId("image-viewer-image").getAttribute("src")).not.toBe(imageUrl(imageId(1)))
  })

  it("a picture that does not load says it could not be loaded, never that it expired, and asks nothing more of the backend", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
    show(row("[Image #1]", [{ n: 1, index: 0 }]))
    fireEvent.click(marks()[0]!)
    fireEvent.error(screen.getByTestId("image-viewer-image"))
    await waitFor(() => expect(screen.getByTestId("image-viewer-gone").textContent).toBe(NOT_LOADED))
    expect(screen.queryByTestId("image-viewer-image")).toBeNull()
    expect(marks()[0]!.getAttribute("data-state")).toBe("ready")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("a picture that does not load leaves its chip as it was: not muted, not expired", async () => {
    show(row("[Image #1]", [{ n: 1, index: 0 }]))
    fireEvent.click(marks()[0]!)
    fireEvent.error(screen.getByTestId("image-viewer-image"))
    await waitFor(() => screen.getByTestId("image-viewer-gone"))
    expect(marks()[0]!.className).not.toContain("text-muted-foreground")
  })
})

describe("a message that is waiting", () => {
  it("shows its markers as text: the chips come with the row once pi has taken it", () => {
    render(<PendingList pending={[{ id: "p1", text: "look [Image #1] and [Image #2]", mode: "steer" }]} />)
    expect(marks()).toHaveLength(0)
    expect(screen.getByText("look [Image #1] and [Image #2]")).toBeTruthy()
  })
})
