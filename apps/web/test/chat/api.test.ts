import { describe, expect, it, vi } from "vitest"
import { chatActions } from "@/lib/chat/api"

function backend(reply: (path: string, body: unknown) => { status: number; body: unknown }) {
  const calls: { path: string; body: unknown; credentials?: RequestCredentials }[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    calls.push({ path: new URL(url).pathname, body, credentials: init.credentials })
    const r = reply(new URL(url).pathname, body)
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  return { calls, actions: chatActions("t7", "http://b", fetchImpl) }
}
const ok = () => ({ status: 200, body: { ok: true } })

describe("chat actions", () => {
  it("send posts the text and sends the cookie", async () => {
    const { calls, actions } = backend(() => ({ status: 200, body: { via: "agent" } }))
    await actions.send("hello")
    expect(calls).toEqual([{ path: "/api/chat/send", body: { terminal: "t7", text: "hello" }, credentials: "include" }])
  })
  it("stop, model and effort go to their own paths", async () => {
    const { calls, actions } = backend(ok)
    await actions.stop()
    await actions.setModel("p/m")
    await actions.setEffort("high")
    expect(calls.map((c) => [c.path, c.body])).toEqual([
      ["/api/chat/stop", { terminal: "t7" }],
      ["/api/chat/model", { terminal: "t7", model: "p/m" }],
      ["/api/chat/effort", { terminal: "t7", effort: "high" }],
    ])
  })
  it("loads an older page and a whole tool result", async () => {
    const { calls, actions } = backend((path) => (path.endsWith("older") ? { status: 200, body: { rows: [], hasMore: false } } : { status: 200, body: { text: "all of it" } }))
    expect(await actions.loadOlder("row-9")).toEqual({ rows: [], hasMore: false })
    expect(await actions.fullToolResult("row-3")).toBe("all of it")
    expect(calls.map((c) => c.body)).toEqual([{ terminal: "t7", before: "row-9" }, { terminal: "t7", row: "row-3" }])
  })
  it("rejects with the backend's sentence, as it is", async () => {
    const { actions } = backend(() => ({ status: 409, body: { error: "This model does not take the effort “max”. It takes: off, low." } }))
    await expect(actions.setEffort("max")).rejects.toThrow("This model does not take the effort “max”. It takes: off, low.")
  })
  it("says so when the backend cannot be reached, and when its answer is not what was expected", async () => {
    const down = chatActions("t7", "http://b", (async () => {
      throw new TypeError("failed")
    }) as typeof fetch)
    await expect(down.send("x")).rejects.toThrow("Cannot reach the backend.")
    const odd = backend(() => ({ status: 200, body: { rows: "no" } }))
    await expect(odd.actions.loadOlder("r")).rejects.toThrow(/Reload the page/)
  })

  it("send carries the images, when there are any, and nothing of them when there are none", async () => {
    const { calls, actions } = backend(() => ({ status: 200, body: { via: "agent" } }))
    const images = [{ n: 1, id: `${"A".repeat(22)}.png` }]
    await actions.send("see [Image #1]", images)
    await actions.send("plain", [])
    await actions.send("plain too")
    expect(calls.map((c) => c.body)).toEqual([{ terminal: "t7", text: "see [Image #1]", images }, { terminal: "t7", text: "plain" }, { terminal: "t7", text: "plain too" }])
  })
})

/** What the upload needs of an XMLHttpRequest, held by the test: it says when, and what, the server answers. */
class FakeXhr {
  static last: FakeXhr
  method = ""
  url = ""
  withCredentials = false
  headers: Record<string, string> = {}
  body: unknown
  status = 0
  responseText = ""
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null }
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor() {
    FakeXhr.last = this
  }
  open(method: string, url: string) {
    this.method = method
    this.url = url
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value
  }
  send(body: unknown) {
    this.body = body
  }
  answer(status: number, body: string) {
    this.status = status
    this.responseText = body
    this.onload?.()
  }
}

describe("uploading an image", () => {
  const image = new Blob(["png bytes"], { type: "image/png" })
  const up = () => chatActions("t7", "http://b", (async () => new Response()) as typeof fetch, () => new FakeXhr() as unknown as XMLHttpRequest)
  const id = `${"A".repeat(22)}.png`

  it("posts the raw file, with its type and the cookie, and resolves with the id", async () => {
    const onProgress = vi.fn()
    const done = up().uploadImage(image, onProgress)
    const x = FakeXhr.last
    expect([x.method, x.url, x.withCredentials, x.headers, x.body]).toEqual(["POST", "http://b/api/images", true, { "Content-Type": "image/png" }, image])
    x.answer(200, JSON.stringify({ id }))
    expect(await done).toBe(id)
    expect(onProgress).toHaveBeenLastCalledWith(1)
  })
  it("tells how much of it is up, as a fraction, and nothing when the browser cannot say", async () => {
    const onProgress = vi.fn()
    const done = up().uploadImage(image, onProgress)
    const x = FakeXhr.last
    x.upload.onprogress?.({ lengthComputable: true, loaded: 25, total: 100 })
    x.upload.onprogress?.({ lengthComputable: false, loaded: 50, total: 0 })
    x.upload.onprogress?.({ lengthComputable: true, loaded: 200, total: 100 })
    expect(onProgress.mock.calls).toEqual([[0.25], [1]])
    x.answer(200, JSON.stringify({ id }))
    await done
  })
  it("rejects with the backend's sentence, as it is", async () => {
    for (const [status, error] of [[413, "This image is over 20 MB."], [415, "HEIC images can't be sent. Export it as JPEG or PNG."], [503, "Images are off: the folder is a symbolic link, not a folder."]] as const) {
      const done = up().uploadImage(image, () => {})
      FakeXhr.last.answer(status, JSON.stringify({ error }))
      await expect(done).rejects.toThrow(error)
    }
  })
  it("says so when the backend cannot be reached, when it answers with no message, and when the answer is not an id", async () => {
    const down = up().uploadImage(image, () => {})
    FakeXhr.last.onerror?.()
    await expect(down).rejects.toThrow("Cannot reach the backend.")
    const none = up().uploadImage(image, () => {})
    FakeXhr.last.answer(502, "<html>")
    await expect(none).rejects.toThrow("The backend answered with status 502 and no message.")
    const bare = up().uploadImage(image, () => {})
    FakeXhr.last.answer(500, "{}")
    await expect(bare).rejects.toThrow("The backend refused (status 500).")
    const odd = up().uploadImage(image, () => {})
    FakeXhr.last.answer(200, JSON.stringify({ id: "../x.png" }))
    await expect(odd).rejects.toThrow(/Reload the page/)
  })
})
