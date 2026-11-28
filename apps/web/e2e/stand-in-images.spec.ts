import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import { expect, test } from "@playwright/test"
import { StandIn } from "./stand-in"

// The stand-in itself (DEV-47): what it says as a pi-live 0.2 and as a 0.3, what it makes of a `send` with `content`, and that it
// ends the connection on a client line over 1 MiB as pi-live does. The browser specs rely on all of it. No browser, no backend.

const MIB = 1024 * 1024
const PNG = { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }
const GIF = { type: "image", data: "R0lGODlhAQABAAAAACw=", mimeType: "image/gif" }

let counter = 0
const agents: StandIn[] = []
const sockets: net.Socket[] = []
test.afterEach(() => {
  for (const s of sockets.splice(0)) s.destroy()
  for (const a of agents.splice(0)) a.close()
})

/** A stand-in on folders of its own, and a client that has said hello to it. */
async function open(features?: string[]) {
  const root = fs.mkdtempSync(`/tmp/hw-standin-${process.pid}-${counter++}-`)
  const liveDir = path.join(root, "live")
  const agent = await StandIn.connect({ liveDir, dir: path.join(root, "sessions"), terminalId: "t1", stepMs: 5, ...(features && { features }) })
  agents.push(agent)
  const published = JSON.parse(fs.readFileSync(path.join(liveDir, `${agent.sessionId}.json`), "utf8")) as { socketPath: string }
  const socket = net.connect(published.socketPath)
  sockets.push(socket)
  const lines: any[] = []
  let ended = false
  let buffer = ""
  socket.setEncoding("utf8")
  socket.on("data", (chunk: string) => {
    buffer += chunk
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      lines.push(JSON.parse(buffer.slice(0, at)))
      buffer = buffer.slice(at + 1)
    }
  })
  socket.on("close", () => (ended = true))
  socket.on("error", () => {})
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 25))
    expect(check()).toBe(true)
  }
  const say = (message: object) => socket.write(JSON.stringify(message) + "\n")
  say({ type: "hello", protocol: 1, client: { name: "test" }, chat: true })
  await until(() => lines.some((l) => l.type === "welcome"))
  const welcome = lines.find((l) => l.type === "welcome")
  const result = async (reqId: string) => {
    await until(() => lines.some((l) => l.type === "action_result" && l.reqId === reqId))
    return lines.find((l) => l.type === "action_result" && l.reqId === reqId)
  }
  return { agent, socket, lines, welcome, say, result, ended: () => ended, until, root }
}

test("as a pi-live 0.2 (the default): no images feature, no input on a model, and a send with content finds nothing to send", async () => {
  const { welcome, say, result, agent } = await open()
  expect(welcome.version).toBe("0.2.0")
  expect(welcome.features).toEqual(["chat", "control"])
  expect(welcome.chat.models.map((m: object) => Object.keys(m).includes("input"))).toEqual([false, false])
  expect("input" in welcome.chat.state.model).toBe(false)
  say({ type: "action", reqId: "a1", op: "send", content: [{ type: "text", text: "hi" }] })
  expect(await result("a1")).toEqual({ type: "action_result", reqId: "a1", ok: false, error: "There is nothing to send." })
  expect(agent.actions).toHaveLength(1)
})

test("as a pi-live 0.3: the images feature, input on every model and on the current one, and content recorded exactly as given", async () => {
  const { welcome, say, result, agent, lines, until } = await open(["chat", "control", "images"])
  expect(welcome.version).toBe("0.3.0")
  expect(welcome.features).toEqual(["chat", "control", "images"])
  expect(welcome.chat.models.map((m: any) => [m.id, m.input])).toEqual([["alpha", ["text", "image"]], ["beta", ["text"]]])
  expect(welcome.chat.state.model.input).toEqual(["text", "image"])
  const content = [{ type: "text", text: "see [Image #1] and [Image #2]" }, PNG, GIF]
  say({ type: "action", reqId: "a1", op: "send", content })
  expect(await result("a1")).toEqual({ type: "action_result", reqId: "a1", ok: true })
  expect(agent.actions).toEqual([{ type: "action", reqId: "a1", op: "send", content }])
  // as pi stores it: the text, then the images after it
  await until(() => lines.some((l) => l.type === "entries"))
  const stored = fs.readFileSync(agent["file"] as string, "utf8").trim().split("\n").map((l) => JSON.parse(l))
  const user = stored.filter((e) => e.message?.role === "user").at(-1)
  expect(user.message.content).toEqual(content)
})

test("as a pi-live 0.3: an images-only send leaves an empty text block ahead of the images, and a switch to the text-only model says so in `state`", async () => {
  const { say, result, agent, lines, until } = await open(["chat", "control", "images"])
  say({ type: "action", reqId: "a1", op: "send", content: [PNG] })
  await result("a1")
  await until(() => lines.some((l) => l.type === "entries"))
  const stored = fs.readFileSync(agent["file"] as string, "utf8").trim().split("\n").map((l) => JSON.parse(l))
  expect(stored.filter((e) => e.message?.role === "user").at(-1).message.content).toEqual([{ type: "text", text: "" }, PNG])
  say({ type: "action", reqId: "a2", op: "set_model", model: "stand/beta" })
  await result("a2")
  await until(() => lines.some((l) => l.type === "state" && l.model?.id === "beta"))
  expect(lines.filter((l) => l.type === "state").at(-1).model.input).toEqual(["text"])
})

test("a line of exactly 1 MiB (without its newline) is taken; one byte more ends the connection, and is counted", async () => {
  const { say, result, agent, socket, ended, until } = await open(["chat", "control", "images"])
  const line = (text: string) => JSON.stringify({ type: "action", reqId: "a1", op: "send", content: [{ type: "text", text }] })
  const fits = line("x".repeat(MIB - Buffer.byteLength(line(""))))
  expect(Buffer.byteLength(fits)).toBe(MIB)
  socket.write(fits + "\n")
  expect(await result("a1")).toEqual({ type: "action_result", reqId: "a1", ok: true })
  expect(agent.overlong).toBe(0)
  const over = line("x".repeat(MIB + 1 - Buffer.byteLength(line(""))))
  expect(Buffer.byteLength(over)).toBe(MIB + 1)
  socket.write(over + "\n")
  await until(() => ended())
  expect(agent.overlong).toBe(1)
  say({ type: "ping" })
})
