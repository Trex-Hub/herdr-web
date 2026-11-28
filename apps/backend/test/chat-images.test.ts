// DEV-45 checkpoint 2: a message with images (send) and the rows that show them, through the real routes, a real hub and a fake pi-live.
import fs from "node:fs";
import path from "node:path";
import { PI_BUILTIN_COMMANDS } from "@herdr-web/agents";
import type { Terminal } from "@herdr-web/core-client";
import type { ServerMessage } from "@herdr-web/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sessionHeader, tmpDir, userEntry } from "../../../packages/agents/test/helpers.js";
import { chatPicture } from "../../../packages/agents/test/fake-pi-live.js";
import { ChatOperations } from "../src/chat-operations.js";
import { HOUR_MS, ImageStore } from "../src/images.js";
import { LivePi } from "./fake-pi.js";
import { imageDirIn, openSocket, ORIGIN, removeImageDir, startHarness, until, type Client, type Harness } from "./helpers.js";

const term = (address: string): Terminal => ({ address, argv: ["pi"], cols: 80, rows: 24, created_ms: 1, cwd: "/", state: "live", screen: "exact", labels: {}, title: "", turn: 0 });

let h: Harness;
let cookie: string;
let pi: LivePi;
const sockets: Client[] = [];

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("pixels")]);
/** Put an image in the folder as an upload does, and give back its id and the path the agent is told. */
async function upload(ext: "png" | "jpg" | "webp" | "gif" = "png"): Promise<{ id: string; file: string }> {
  const id = await h.images.put(png, ext);
  return { id, file: path.join(h.images.dir, id) };
}
/** Make the file's mtime `ageMs` ago, as a file that was uploaded then. */
const age = (file: string, ageMs: number) => {
  const t = new Date(Date.now() - ageMs);
  fs.utimesSync(file, t, t);
};

async function post(name: string, body: unknown) {
  const res = await fetch(`${h.base}/api/chat/${name}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}
const send = (text: string, images?: unknown) => post("send", { terminal: "t1", text, ...(images !== undefined && { images }) });
const coreSends = () => h.core.calls.filter((c) => c.method === "terminal.send");
const sentTexts = () => pi.actions.filter((a) => a["op"] === "send").map((a) => a["text"]);

function sessionFile(...texts: string[]): string {
  const file = path.join(tmpDir(), "session.jsonl");
  const lines = [sessionHeader, ...texts.map((t, i) => userEntry(i === 0 ? null : `u${i}`, t, `u${i + 1}`))];
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l) + "\n").join(""));
  return file;
}

async function startPi(file: string | null): Promise<void> {
  pi = await LivePi.start(h.liveDir!, { terminal: "t1", file, config: { chat: chatPicture() } });
  await until(() => h.chat.has("t1"));
}

beforeEach(async () => {
  h = await startHarness({ connectCore: false, live: { terminalWaitMs: 300, coreWaitMs: 500, followMs: 600, connection: { thread: { actionTimeoutMs: 300, entryWaitMs: 100 } } } });
  h.core.terminals = [term("t1")];
  h.core.rpc.set("terminal.send", () => ({ turn: 1, started: true, status: "idle" }));
  h.session.start();
  await until(() => h.session.state === "connected" && h.session.store.get("t1") !== undefined);
  cookie = await h.cookie();
});
afterEach(async () => {
  for (const c of sockets.splice(0)) c.close();
  await h.stop();
  await pi?.stop();
});

describe("send with images: the path goes into the text", () => {
  beforeEach(() => startPi(sessionFile("first")));

  it("writes each marker as [Image #n: <absolute path of its file>], in place, and sends that", async () => {
    const a = await upload();
    const b = await upload("jpg");
    const r = await send("compare [Image #1] with [Image #2], please", [{ n: 1, id: a.id }, { n: 2, id: b.id }]);
    expect(r).toEqual({ status: 200, body: { via: "agent" } });
    expect(sentTexts()).toEqual([`compare [Image #1: ${a.file}] with [Image #2: ${b.file}], please`]);
    expect(path.isAbsolute(a.file)).toBe(true);
    expect(fs.readFileSync(a.file)).toEqual(png);
  });

  it("uses the folder as the store knows it, with symbolic links resolved (what pi's guardrails compare)", async () => {
    const a = await upload();
    await send("[Image #1]", [{ n: 1, id: a.id }]);
    expect(sentTexts()[0]).toBe(`[Image #1: ${fs.realpathSync(h.images.dir)}/${a.id}]`);
  });

  it("sends a message of nothing but a marker", async () => {
    const a = await upload("webp");
    expect((await send("[Image #1]", [{ n: 1, id: a.id }])).status).toBe(200);
    expect(sentTexts()).toEqual([`[Image #1: ${a.file}]`]);
  });

  it("writes every copy of a marker, and any number in 1 to 99", async () => {
    const a = await upload();
    await send("[Image #99] and [Image #99]", [{ n: 99, id: a.id }]);
    expect(sentTexts()).toEqual([`[Image #99: ${a.file}] and [Image #99: ${a.file}]`]);
  });

  it("is one pass: a marker of an image that is not attached, and a look-alike, stay as they are", async () => {
    const a = await upload();
    await send("[Image #1] [Image #2] [Image #11] [Image #01] [image #1] [Image #1 ]", [{ n: 1, id: a.id }]);
    expect(sentTexts()).toEqual([`[Image #1: ${a.file}] [Image #2] [Image #11] [Image #01] [image #1] [Image #1 ]`]);
  });

  it("one file under two numbers is two markers with the same path", async () => {
    const a = await upload();
    await send("[Image #1][Image #2]", [{ n: 1, id: a.id }, { n: 2, id: a.id }]);
    expect(sentTexts()).toEqual([`[Image #1: ${a.file}][Image #2: ${a.file}]`]);
  });

  it("sends a message without images as it is, markers or not", async () => {
    await send("[Image #1] stays");
    await send("plain", []);
    expect(sentTexts()).toEqual(["[Image #1] stays", "plain"]);
  });

  it("a skill, a prompt template or an extension's command goes with its paths like a message", async () => {
    const a = await upload();
    expect((await send("/skill:review [Image #1]", [{ n: 1, id: a.id }])).body).toEqual({ via: "agent" });
    expect(sentTexts()).toEqual([`/skill:review [Image #1: ${a.file}]`]);
    expect(coreSends()).toEqual([]);
  });
});

describe("send with images: what is refused", () => {
  beforeEach(() => startPi(sessionFile("first")));

  it("an image whose marker is not in the message is a 400 naming it, and nothing is sent", async () => {
    const a = await upload();
    const b = await upload();
    expect(await send("only [Image #1]", [{ n: 1, id: a.id }, { n: 2, id: b.id }])).toEqual({ status: 400, body: { error: "Image #2 is not in the message." } });
    expect(await send("no marker at all", [{ n: 3, id: a.id }])).toEqual({ status: 400, body: { error: "Image #3 is not in the message." } });
    expect(await send("[Image #11]", [{ n: 1, id: a.id }])).toEqual({ status: 400, body: { error: "Image #1 is not in the message." } });
    expect(pi.actions).toEqual([]);
    expect(coreSends()).toEqual([]);
  });

  it("an image that has expired is a 409, deleted or not: past its lifetime counts before the sweep has come", async () => {
    const gone = await upload();
    fs.unlinkSync(gone.file);
    expect(await send("[Image #1]", [{ n: 1, id: gone.id }])).toEqual({ status: 409, body: { error: "Image #1 has expired. Remove it and attach it again." } });
    const old = await upload();
    age(old.file, 49 * HOUR_MS);
    expect(fs.existsSync(old.file)).toBe(true);
    expect(await send("a [Image #4]", [{ n: 4, id: old.id }])).toEqual({ status: 409, body: { error: "Image #4 has expired. Remove it and attach it again." } });
    const fresh = await upload();
    age(fresh.file, 47 * HOUR_MS);
    expect((await send("[Image #1]", [{ n: 1, id: fresh.id }])).status).toBe(200);
    expect(sentTexts()).toEqual([`[Image #1: ${fresh.file}]`]);
  });

  it("an id that was never uploaded is the same 409", async () => {
    const r = await send("[Image #1]", [{ n: 1, id: `${"Z".repeat(22)}.png` }]);
    expect(r).toEqual({ status: 409, body: { error: "Image #1 has expired. Remove it and attach it again." } });
  });

  it("the first image that fails decides, in the order of the list: a marker missing before an expired file", async () => {
    const a = await upload();
    age(a.file, 49 * HOUR_MS);
    expect((await send("[Image #1]", [{ n: 2, id: a.id }, { n: 1, id: a.id }])).body).toEqual({ error: "Image #2 is not in the message." });
    expect((await send("[Image #1] [Image #2]", [{ n: 2, id: a.id }, { n: 1, id: a.id }])).body).toEqual({ error: "Image #2 has expired. Remove it and attach it again." });
    expect(pi.actions).toEqual([]);
  });

  it("an image beside a command of pi's is a 400, for every one of pi's own commands and for /compact and /name", async () => {
    const a = await upload();
    for (const name of PI_BUILTIN_COMMANDS) {
      const r = await send(`/${name} [Image #1]`, [{ n: 1, id: a.id }]);
      expect(r, name).toEqual({ status: 400, body: { error: `Images can't go with /${name}.` } });
    }
    expect(await send("/compact", [{ n: 1, id: a.id }])).toEqual({ status: 400, body: { error: "Images can't go with /compact." } });
    expect(await send("/name", [{ n: 1, id: a.id }])).toEqual({ status: 400, body: { error: "Images can't go with /name." } });
    expect(pi.actions).toEqual([]);
    expect(coreSends()).toEqual([]);
  });

  it("the command is refused before the markers are looked at", async () => {
    const a = await upload();
    expect((await send("/model", [{ n: 1, id: a.id }])).body).toEqual({ error: "Images can't go with /model." });
  });

  it("the same commands go as they always did without images, and a command that only looks like one is sent with its paths", async () => {
    const a = await upload();
    expect((await send("/compact keep the plan")).body).toEqual({ via: "agent" });
    expect((await send("/model")).body).toEqual({ via: "terminal" });
    expect((await send("/compactx [Image #1]", [{ n: 1, id: a.id }])).body).toEqual({ via: "agent" });
    expect((await send("/Compact [Image #1]", [{ n: 1, id: a.id }])).body).toEqual({ via: "agent" });
    expect(sentTexts()).toEqual([`/compactx [Image #1: ${a.file}]`, `/Compact [Image #1: ${a.file}]`]);
  });

  it.each([
    ["six images", Array.from({ length: 6 }, (_, n) => ({ n: n + 1, id: `${"A".repeat(22)}.png` }))],
    ["a number twice", [{ n: 1, id: `${"A".repeat(22)}.png` }, { n: 1, id: `${"B".repeat(22)}.png` }]],
    ["a number of 0", [{ n: 0, id: `${"A".repeat(22)}.png` }]],
    ["a number of 100", [{ n: 100, id: `${"A".repeat(22)}.png` }]],
    ["a path for an id", [{ n: 1, id: "/etc/passwd" }]],
    ["an id out of the folder", [{ n: 1, id: `../${"A".repeat(22)}.png` }]],
    ["an id with another extension", [{ n: 1, id: `${"A".repeat(22)}.svg` }]],
    ["an extra key", [{ n: 1, id: `${"A".repeat(22)}.png`, path: "/etc/passwd" }]],
    ["images that are not a list", "yes"],
  ])("a body with %s is a 400 that names the field, and nothing is sent", async (_name, images) => {
    const r = await send("[Image #1]", images);
    expect(r.status).toBe(400);
    expect(r.body["error"]).toMatch(/^Bad request: images/);
    expect(pi.actions).toEqual([]);
  });

  it("need the cookie and an allowed Origin like every send", async () => {
    const a = await upload();
    const body = JSON.stringify({ terminal: "t1", text: "[Image #1]", images: [{ n: 1, id: a.id }] });
    expect((await fetch(`${h.base}/api/chat/send`, { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN }, body })).status).toBe(401);
    expect((await fetch(`${h.base}/api/chat/send`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "http://evil.example", Cookie: cookie }, body })).status).toBe(403);
    expect(pi.actions).toEqual([]);
  });

  it("images that are off are a 503 with the sentence, whatever the markers are", async () => {
    const off = ImageStore.unavailable("there is no folder for them");
    const operations = new ChatOperations(h.session, h.chat, off);
    await expect(operations.send({ terminal: "t1", text: "[Image #1]", images: [{ n: 1, id: `${"A".repeat(22)}.png` }] })).rejects.toMatchObject({ status: 503, message: "Images are off: there is no folder for them." });
    expect(pi.actions).toEqual([]);
    await expect(operations.send({ terminal: "t1", text: "hello" })).resolves.toEqual({ via: "agent" });
  });
});

describe("send with images: a terminal that cannot take it", () => {
  it("is refused as before, and the file is not looked at", async () => {
    const a = await upload();
    const r = await post("send", { terminal: "t1", text: "[Image #1]", images: [{ n: 1, id: a.id }] });
    expect(r.status).toBe(409);
  });
});

describe("PROTOCOL.md, send with images", () => {
  const doc = fs.readFileSync(path.join(import.meta.dirname, "../../../packages/protocol/PROTOCOL.md"), "utf8");
  const chat = doc.slice(doc.indexOf("## Chat:"), doc.indexOf("## Records"));

  it("quotes the sentences the bridge answers with, as it answers them", () => {
    for (const sentence of ["Image #n is not in the message.", "Image #n has expired. Remove it and attach it again.", "Images can't go with /<name>.", "Images are off: <reason>."]) {
      expect(chat, sentence).toContain(`"${sentence}"`);
    }
  });
});

describe("rows with images", () => {
  const rowsOf = async (...texts: string[]) => {
    await startPi(sessionFile(...texts));
    const c = await openSocket(h, { Origin: ORIGIN, Cookie: cookie });
    sockets.push(c);
    await until(() => c.messages.some((m) => m.type === "snapshot"));
    c.send(JSON.stringify({ type: "chat.subscribe", terminal: "t1" }));
    await until(() => c.messages.some((m) => m.type === "chat.snapshot"));
    const snapshot = c.messages.find((m): m is Extract<ServerMessage, { type: "chat.snapshot" }> => m.type === "chat.snapshot")!;
    return { client: c, snapshot: snapshot.snapshot };
  };

  it("shows what the user sent: the marker, the file's id, and when the file goes", async () => {
    const a = await upload();
    const t = Date.now() - 10 * HOUR_MS;
    age(a.file, 10 * HOUR_MS);
    const { snapshot } = await rowsOf(`look at [Image #1: ${a.file}] please`);
    expect(snapshot.rows[0]).toMatchObject({ kind: "user", text: "look at [Image #1] please", images: 0 });
    const row = snapshot.rows[0] as { imageIds: { n: number; id: string; expiresAt: number | null }[] };
    expect(row.imageIds).toHaveLength(1);
    expect(row.imageIds[0]).toMatchObject({ n: 1, id: a.id });
    expect(Math.abs(row.imageIds[0]!.expiresAt! - (t + 48 * HOUR_MS))).toBeLessThan(5000);
    expect(snapshot.identity.title).toBe("look at [Image #1] please");
  });

  it("is what send wrote: the message goes in, and its row is the marker again", async () => {
    const a = await upload();
    const { snapshot } = await rowsOf(`[Image #1: ${a.file}]`);
    expect(snapshot.rows[0]).toMatchObject({ text: "[Image #1]", imageIds: [{ n: 1, id: a.id }] });
  });

  it("gives null for a file that is gone, and leaves a path of another folder as it was", async () => {
    const gone = await upload();
    fs.unlinkSync(gone.file);
    const { snapshot } = await rowsOf(`[Image #1: ${gone.file}]`, `[Image #1: /tmp/elsewhere/${gone.id}]`);
    expect(snapshot.rows[0]).toMatchObject({ text: "[Image #1]", imageIds: [{ n: 1, id: gone.id, expiresAt: null }] });
    expect(snapshot.rows[1]).toMatchObject({ text: `[Image #1: /tmp/elsewhere/${gone.id}]` });
    expect("imageIds" in snapshot.rows[1]!).toBe(false);
  });

  it("shows a file past its lifetime that the sweep has not come to with the time it went", async () => {
    const a = await upload();
    age(a.file, 50 * HOUR_MS);
    const { snapshot } = await rowsOf(`[Image #1: ${a.file}]`);
    const [ref] = (snapshot.rows[0] as { imageIds: { expiresAt: number }[] }).imageIds;
    expect(ref!.expiresAt).toBeLessThan(Date.now());
  });

  it("shows a queued message with its marker and imageIds", async () => {
    const a = await upload();
    const { client } = await rowsOf("first");
    pi.send({ type: "state", leafId: "u1", model: null, effort: null, efforts: [], working: true, pending: [{ id: "p1", text: `queued [Image #2: ${a.file}]`, mode: "followUp" }], usage: null, name: null });
    await until(() => JSON.stringify(client.messages).includes("queued [Image #2]"));
    const text = JSON.stringify(client.messages);
    expect(text).toContain(`"imageIds":[{"n":2,"id":"${a.id}"`);
    expect(text).not.toContain(a.file);
  });

  it("show texts as written when images are off, as a bridge without a folder does", async () => {
    await pi?.stop();
    await h.stop();
    const own = imageDirIn();
    try {
      h = await startHarness({ connectCore: false, images: ImageStore.unavailable("a test"), live: { terminalWaitMs: 300, coreWaitMs: 500, followMs: 600 } });
      h.core.terminals = [term("t1")];
      h.session.start();
      await until(() => h.session.state === "connected" && h.session.store.get("t1") !== undefined);
      cookie = await h.cookie();
      const text = `[Image #1: ${own}/${"A".repeat(22)}.png]`;
      await startPi(sessionFile(text));
      const c = await openSocket(h, { Origin: ORIGIN, Cookie: cookie });
      sockets.push(c);
      await until(() => c.messages.some((m) => m.type === "snapshot"));
      c.send(JSON.stringify({ type: "chat.subscribe", terminal: "t1" }));
      await until(() => c.messages.some((m) => m.type === "chat.snapshot"));
      const snapshot = c.messages.find((m): m is Extract<ServerMessage, { type: "chat.snapshot" }> => m.type === "chat.snapshot")!;
      expect(snapshot.snapshot.rows[0]).toMatchObject({ text });
    } finally {
      removeImageDir(own);
    }
  });
});
