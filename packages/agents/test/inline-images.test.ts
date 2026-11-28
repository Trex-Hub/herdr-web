import { describe, expect, it } from "vitest"
import { ActionError, LineTooLong, type SendBlock } from "../src/thread.js"
import type { ThreadAction } from "../src/pi-live/wire.js"
import { ext, openThread, state } from "./helpers.js"

const PNG: SendBlock = { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }
const blocks: SendBlock[] = [{ type: "text", text: "see [Image #1]" }, PNG]
const PATHS = "see [Image #1: /tmp/herdr-web-images-501/AAAAAAAAAAAAAAAAAAAAAA.png]"

const sees = { provider: "p", id: "eyes", name: "Eyes", reasoning: false, input: ["text", "image"] }
const blind = { provider: "p", id: "blind", name: "Blind", reasoning: false, input: ["text"] }
const silent = { provider: "p", id: "silent", name: "Silent", reasoning: false } // an older pi-live does not say

const later = () => new Promise((r) => setTimeout(r, 0))
const lastAction = (sent: ThreadAction[]) => sent.at(-1)!
const sentOf = (sent: ThreadAction[]) => sent.map(({ type: _t, id: _i, ...rest }) => rest)

describe("whether a send can carry its images (pi-live 0.3)", () => {
  it.each([
    ["the pi-live says images and the model reads them", { inlineImages: true }, sees, true],
    ["the pi-live does not say images (0.2)", {}, sees, false],
    ["the pi-live says images but the model takes text only", { inlineImages: true }, blind, false],
    ["the pi-live says images but does not say what the model takes", { inlineImages: true }, silent, false],
    ["the pi-live says images and there is no current model", { inlineImages: true }, null, false],
    ["this pi cannot be chatted with", { inlineImages: true, disabled: "Control is off for this pi." }, sees, false],
  ])("%s", (_why, options, model, expected) => {
    const { thread } = openThread(null, options, { model })
    expect(thread.canSendImages()).toBe(expected)
  })

  it("follows the model: a switch to a text-only model, and back", () => {
    const { thread } = openThread(null, { inlineImages: true }, { model: sees })
    expect(thread.canSendImages()).toBe(true)
    thread.handle(ext(state({ model: blind })))
    expect(thread.canSendImages()).toBe(false)
    thread.handle(ext(state({ model: sees })))
    expect(thread.canSendImages()).toBe(true)
  })
})

describe("send with images", () => {
  it("goes as content, exactly as given and with no text field, when it can", async () => {
    const { thread, sent } = openThread(null, { inlineImages: true }, { model: sees })
    const p = thread.send(PATHS, blocks)
    expect(sentOf(sent)).toEqual([{ op: "send", content: blocks }])
    thread.settle(lastAction(sent).id, null)
    await expect(p).resolves.toBeUndefined()
  })

  it.each([
    ["an older pi-live", { }, sees],
    ["a model that takes text only", { inlineImages: true }, blind],
    ["a model that is not said", { inlineImages: true }, silent],
  ])("goes as the text with paths for %s, and the blocks are never looked at", async (_why, options, model) => {
    const { thread, sent } = openThread(null, options, { model })
    const p = thread.send(PATHS, blocks)
    expect(sentOf(sent)).toEqual([{ op: "send", text: PATHS }])
    thread.settle(lastAction(sent).id, null)
    await p
  })

  it("goes as the text when no blocks are offered", async () => {
    const { thread, sent } = openThread(null, { inlineImages: true }, { model: sees })
    const p = thread.send("plain")
    expect(sentOf(sent)).toEqual([{ op: "send", text: "plain" }])
    thread.settle(lastAction(sent).id, null)
    await p
  })

  it("is refused here when the text is blank, with nothing sent", async () => {
    const { thread, sent } = openThread(null, { inlineImages: true }, { model: sees })
    await expect(thread.send("  ", blocks)).rejects.toThrow("There is nothing to send.")
    expect(sent).toEqual([])
  })

  it("pi's refusal of the content is the answer: nothing is sent again", async () => {
    const { thread, sent } = openThread(null, { inlineImages: true }, { model: sees })
    const p = thread.send(PATHS, blocks)
    thread.settle(lastAction(sent).id, "pi can't send a “audio” block. Use text or image blocks.")
    await expect(p).rejects.toThrow("pi can't send a “audio” block.")
    expect(sent).toHaveLength(1)
  })
})

describe("a line that is too long for pi-live", () => {
  /** A transport that refuses any `content` the way the connection refuses a line over 1 MiB: before writing. */
  function tooLongFor(content: boolean, log: string[], options: { texts?: boolean } = {}) {
    const written: ThreadAction[] = []
    const o = openThread(
      null,
      {
        inlineImages: true,
        log: (l) => log.push(l),
        send: (m) => {
          if (("content" in m && content) || ("text" in m && options.texts)) throw new LineTooLong("That message is too long to send to pi (over 1 MiB). Shorten it.")
          written.push(m)
        },
      },
      { model: sees },
    )
    return { ...o, written }
  }

  it("goes by paths instead, with one line in the log, and the answer is the paths message's", async () => {
    const log: string[] = []
    const { thread, written } = tooLongFor(true, log)
    const p = thread.send(PATHS, blocks)
    await later()
    expect(sentOf(written)).toEqual([{ op: "send", text: PATHS }])
    thread.settle(lastAction(written).id, null)
    await expect(p).resolves.toBeUndefined()
    expect(log).toEqual(["pi-live: a message with 1 image is over the 1,048,576 bytes pi-live takes in a line; sent with file paths"])
  })

  it("says how many images, in the plural when there are more", async () => {
    const log: string[] = []
    const { thread, written } = tooLongFor(true, log)
    const p = thread.send(PATHS, [blocks[0]!, PNG, PNG, PNG])
    await later()
    thread.settle(lastAction(written).id, null)
    await p
    expect(log).toEqual(["pi-live: a message with 3 images is over the 1,048,576 bytes pi-live takes in a line; sent with file paths"])
  })

  it("is the only case that goes by paths: a send by paths that is too long is still refused with its sentence, and says nothing in the log", async () => {
    const log: string[] = []
    const { thread, written } = tooLongFor(false, log, { texts: true })
    await expect(thread.send("x")).rejects.toBeInstanceOf(LineTooLong)
    await expect(thread.send("x", undefined)).rejects.toThrow(/too long/)
    expect(written).toEqual([])
    expect(log).toEqual([])
  })

  it("when the paths message is too long as well, that is refused, and the log still has the one line", async () => {
    const log: string[] = []
    const { thread, written } = tooLongFor(true, log, { texts: true })
    await expect(thread.send(PATHS, blocks)).rejects.toThrow(/too long/)
    await expect(thread.send(PATHS, blocks)).rejects.toBeInstanceOf(ActionError)
    expect(written).toEqual([])
    expect(log).toHaveLength(2) // one per message, never two for one message
  })

  it("does not look like a too-long line when pi-live's own refusal says so: that is the answer, not a retry", async () => {
    const { thread, sent } = openThread(null, { inlineImages: true }, { model: sees })
    const p = thread.send(PATHS, blocks)
    thread.settle(lastAction(sent).id, "too long")
    await expect(p).rejects.toThrow("too long")
    expect(sent).toHaveLength(1)
  })
})

describe("capabilities say whether a model reads images", () => {
  it("true or false from what pi-live lists as input, null when it does not say", () => {
    const { thread } = openThread(null, { inlineImages: true }, { model: sees })
    thread.handle(ext({ type: "models", list: [{ ...sees, efforts: ["off"] }, { ...blind, efforts: ["off"] }, { ...silent, efforts: ["off"] }] }))
    expect(thread.snapshot().capabilities.models?.list).toEqual([
      { id: "p/eyes", name: "Eyes", reasoning: false, images: true },
      { id: "p/blind", name: "Blind", reasoning: false, images: false },
      { id: "p/silent", name: "Silent", reasoning: false, images: null },
    ])
  })

  it("is the model's own answer, whatever the pi-live's features: a pi-live 0.3 with control off still says it", () => {
    const { thread } = openThread(null, {}, { model: sees })
    thread.handle(ext({ type: "models", list: [{ ...blind, efforts: ["off"] }] }))
    expect(thread.snapshot().capabilities.models?.list[0]?.images).toBe(false)
  })
})
