// DEV-47 checkpoint 2: a message that went to pi with its images inside shows chips, and its images are served from the session file.
import fs from "node:fs";
import path from "node:path";
import type { Terminal } from "@herdr-web/core-client";
import type { ServerMessage } from "@herdr-web/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assistantEntry, sessionHeader, tmpDir, userEntry } from "../../../packages/agents/test/helpers.js";
import { chatPicture } from "../../../packages/agents/test/fake-pi-live.js";
import { ImageStore } from "../src/images.js";
import { LivePi } from "./fake-pi.js";
import { openSocket, ORIGIN, startHarness, until, type Client, type Harness } from "./helpers.js";

const term = (address: string, state: Terminal["state"] = "live"): Terminal => ({ address, argv: ["pi"], cols: 80, rows: 24, created_ms: 1, cwd: "/", state, screen: "exact", labels: {}, title: "", turn: 0 });

let h: Harness;
let cookie: string;
let pi: LivePi;
const sockets: Client[] = [];

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("pixels")]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("jfif")]);
const GIF = Buffer.from("GIF89a-frames");
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([4, 0, 0, 0]), Buffer.from("WEBPVP8 ")]);
const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.from("....")]);
const HTML = Buffer.from("<html><script>alert(1)</script></html>");

/** A user entry as pi stores a message sent with `content`: its text, then one image block for each of `images`. */
function withImages(parentId: string | null, text: string, images: { bytes: Buffer; mimeType?: string }[], id: string) {
  const blocks = images.map(({ bytes, mimeType }) => ({ type: "image", data: bytes.toString("base64"), mimeType: mimeType ?? "image/png" }));
  return { type: "message", id, parentId, timestamp: "2026-11-15T10:00:00.000Z", message: { role: "user", content: [{ type: "text", text }, ...blocks], timestamp: 1 } };
}
function sessionFile(...entries: unknown[]): string {
  const file = path.join(tmpDir(), "session.jsonl");
  fs.writeFileSync(file, [sessionHeader, ...entries].map((l) => JSON.stringify(l) + "\n").join(""));
  return file;
}
const twoImages = () => sessionFile(userEntry(null, "first", "u0"), withImages("u0", "[Image #2] then [Image #1]", [{ bytes: PNG }, { bytes: JPEG, mimeType: "image/png" }], "u1"), assistantEntry("u1", [{ type: "text", text: "seen" }], "a1"));

async function setup(options: Parameters<typeof startHarness>[0] = {}): Promise<void> {
  h = await startHarness({ connectCore: false, live: { terminalWaitMs: 300, coreWaitMs: 500, followMs: 600 }, ...options });
  h.core.terminals = [term("t1")];
  h.session.start();
  await until(() => h.session.state === "connected" && h.session.store.get("t1") !== undefined);
  cookie = await h.cookie();
}
async function startPi(file: string | null): Promise<void> {
  pi = await LivePi.start(h.liveDir!, { terminal: "t1", file, config: { chat: chatPicture() } });
  await until(() => h.chat.has("t1"));
}
const get = (url: string, headers: Record<string, string> = { Cookie: cookie }) => fetch(`${h.base}${url}`, { headers });
/** Another pi on the same terminal, after the first one has gone: the new thread is the one asked. */
async function restart(start: () => Promise<void>): Promise<void> {
  await pi.stop();
  await until(() => !h.chat.has("t1"));
  await start();
}
const image = (row: string, index: number | string, terminal = "t1") => get(`/api/chat/${terminal}/rows/${encodeURIComponent(row)}/images/${index}`);

beforeEach(() => setup());
afterEach(async () => {
  for (const c of sockets.splice(0)) c.close();
  await h.stop();
  await pi?.stop();
});

describe("GET /api/chat/<terminal>/rows/<row>/images/<index>", () => {
  const withBlocks = (images: { bytes: Buffer; mimeType?: string }[]) => startPi(sessionFile(withImages(null, "x", images, "u1")));
  beforeEach(() => startPi(twoImages()));

  it("serves the image block of the row, with the type its bytes are, and the headers for an image that never changes", async () => {
    const res = await image("u1", 0);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG);
  });

  it("counts the image blocks from 0, in the order they are in the message", async () => {
    const res = await image("u1", 1);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(JPEG);
  });

  it("gives each of the four types by its bytes, whatever the session file says it is", async () => {
    await restart(() => withBlocks([{ bytes: PNG, mimeType: "text/html" }, { bytes: JPEG, mimeType: "image/gif" }, { bytes: GIF, mimeType: "image/png" }, { bytes: WEBP, mimeType: "image/jpeg" }]));
    const types = await Promise.all([0, 1, 2, 3].map(async (i) => (await image("u1", i)).headers.get("content-type")));
    expect(types).toEqual(["image/png", "image/jpeg", "image/gif", "image/webp"]);
  });

  it("is a 404 for bytes that are not one of the four types: text, HTML, HEIC, nothing", async () => {
    await restart(() => withBlocks([{ bytes: HTML, mimeType: "image/png" }, { bytes: HEIC, mimeType: "image/heic" }, { bytes: Buffer.alloc(0) }, { bytes: Buffer.from("hello") }, { bytes: PNG }]));
    expect((await image("u1", 4)).status).toBe(200); // the session is read: the others are refused for what they are
    for (const i of [0, 1, 2, 3]) {
      const res = await image("u1", i);
      expect(res.status, `block ${i}`).toBe(404);
      expect(res.headers.get("content-type")).toMatch(/json/);
      expect(await res.json()).toEqual({ error: "There is no such image." });
    }
  });

  it.each([
    ["an index past the last image", "u1", "2"],
    ["a far index", "u1", "999999"],
    ["a negative index", "u1", "-1"],
    ["a fraction", "u1", "0.5"],
    ["a word", "u1", "first"],
    ["an empty-looking number with a leading 0", "u1", "00"],
    ["a number written with a plus", "u1", "%2B1"],
    ["an exponent", "u1", "1e0"],
    ["seven digits", "u1", "1000000"],
    ["a row of a message with no images", "u0", "0"],
    ["a row that is not an image's message", "a1", "0"],
    ["a row of the assistant's block", "a1.0", "0"],
    ["a row that is not there", "u9", "0"],
    ["a row id that is a path", "..%2Fu1", "0"],
    ["a row id of an object property", "__proto__", "0"],
  ])("is a 404 for %s", async (_why, row, index) => {
    const res = await get(`/api/chat/t1/rows/${row}/images/${index}`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "There is no such image." });
  });

  it("is a 404 for a terminal that is not there, not on this computer, or not a terminal name", async () => {
    for (const terminal of ["t9", "T1", "m1%2Ft1", "t1%2F..", "tt1.", "%20t1"]) expect((await image("u1", 0, terminal)).status, terminal).toBe(404);
  });

  it("needs the cookie", async () => {
    expect((await get("/api/chat/t1/rows/u1/images/0", {})).status).toBe(401);
    expect((await get("/api/chat/t1/rows/u1/images/0", { Cookie: "herdr_web_session=nope" })).status).toBe(401);
    expect((await get("/api/chat/t1/rows/u1/images/0", { Cookie: cookie })).status).toBe(200);
  });

  it("is only a GET", async () => {
    const res = await fetch(`${h.base}/api/chat/t1/rows/u1/images/0`, { method: "POST", headers: { Cookie: cookie, Origin: ORIGIN } });
    expect(res.status).not.toBe(200);
  });

  it("is a 404 when the terminal has ended", async () => {
    expect((await image("u1", 0)).status).toBe(200);
    h.core.event("finished", "t1", { reason: "exited", exit_code: 0, signal: null, finished_ms: 5 });
    await until(() => pi.connections === 0);
    await until(() => h.session.store.get("t1")?.state === "finished");
    expect((await image("u1", 0)).status).toBe(404);
  });

  it("answers the browser's cross-origin check as the other reads do", async () => {
    const res = await get("/api/chat/t1/rows/u1/images/0", { Cookie: cookie, Origin: ORIGIN });
    expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
  });
});

describe("GET of an image when there is no pi", () => {
  it("is a 404 for a terminal without a thread", async () => {
    expect((await image("u1", 0)).status).toBe(404);
  });
});

describe("the image folder has nothing to do with it", () => {
  it("serves an image while the folder is off, and shows its chips", async () => {
    await pi?.stop();
    await h.stop();
    await setup({ images: ImageStore.unavailable("a test") });
    await startPi(twoImages());
    expect((await image("u1", 0)).status).toBe(200);
    const { snapshot } = await rowsOf();
    expect(snapshot.rows.find((r) => r.id === "u1")).toMatchObject({ inlineImages: [{ n: 2, index: 1 }, { n: 1, index: 0 }] });
  });

  it("serves an image whose message never touched the folder: nothing of it is there to expire", async () => {
    await startPi(twoImages());
    expect(fs.readdirSync(h.images.dir)).toEqual([]);
    const res = await image("u1", 1);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(JPEG);
  });
});

async function rowsOf() {
  const c = await openSocket(h, { Origin: ORIGIN, Cookie: cookie });
  sockets.push(c);
  await until(() => c.messages.some((m) => m.type === "snapshot"));
  c.send(JSON.stringify({ type: "chat.subscribe", terminal: "t1" }));
  await until(() => c.messages.some((m) => m.type === "chat.snapshot"));
  const snapshot = c.messages.find((m): m is Extract<ServerMessage, { type: "chat.snapshot" }> => m.type === "chat.snapshot")!;
  return { client: c, snapshot: snapshot.snapshot };
}

describe("rows with images inside the messages", () => {
  it("shows a message with its chips and no image data, and the path one beside it with its own", async () => {
    const id = await h.images.put(PNG, "png");
    const by = `by path [Image #1: ${path.join(h.images.dir, id)}]`;
    await startPi(sessionFile(userEntry(null, by, "u0"), withImages("u0", "inline [Image #1]\n\n[Image: original 4000x3000, displayed at 2000x1500. Multiply coordinates by 2.00 to map to original image.]", [{ bytes: PNG }], "u1")));
    const { snapshot } = await rowsOf();
    expect(snapshot.rows[0]).toMatchObject({ text: "by path [Image #1]", images: 0, imageIds: [{ n: 1, id }] });
    expect("inlineImages" in snapshot.rows[0]!).toBe(false);
    expect(snapshot.rows[1]).toMatchObject({ text: "inline [Image #1]", images: 1, inlineImages: [{ n: 1, index: 0 }] });
    expect("imageIds" in snapshot.rows[1]!).toBe(false);
    expect(JSON.stringify(snapshot)).not.toContain(PNG.toString("base64"));
  });

  it("has no chips when pi dropped an image, and takes pi's note out of the text", async () => {
    await startPi(sessionFile(withImages(null, "[Image #1] [Image #2]\n\n[Image omitted: could not be converted to a supported inline image format.]", [{ bytes: PNG }], "u1")));
    const { snapshot } = await rowsOf();
    expect(snapshot.rows[0]).toMatchObject({ text: "[Image #1] [Image #2]", images: 1 });
    expect("inlineImages" in snapshot.rows[0]!).toBe(false);
  });

  it("shows a queued message with plain markers, then the chips once pi has taken it", async () => {
    const file = sessionFile(userEntry(null, "first", "u1"));
    await startPi(file);
    const { client, snapshot } = await rowsOf();
    expect(snapshot.rows).toHaveLength(1);
    pi.send({ type: "state", leafId: "u1", model: null, effort: null, efforts: [], working: true, pending: [{ id: "p1", text: "queued [Image #1]", mode: "followUp" }], usage: null, name: null });
    await until(() => JSON.stringify(client.messages).includes("queued [Image #1]"));
    const queued = JSON.stringify(client.messages.filter((m) => m.type === "chat.change"));
    expect(queued).toContain('"pending":[{"id":"p1","text":"queued [Image #1]","mode":"followUp"}]');
    expect(queued).not.toContain("imageIds");
    expect(queued).not.toContain("inlineImages");

    fs.appendFileSync(file, JSON.stringify(withImages("u1", "queued [Image #1]", [{ bytes: PNG }], "u2")) + "\n");
    pi.send({ type: "state", leafId: "u2", model: null, effort: null, efforts: [], working: true, pending: [], usage: null, name: null });
    await until(() => JSON.stringify(client.messages).includes("inlineImages"));
    const taken = JSON.stringify(client.messages.slice(-4));
    expect(taken).toContain('"inlineImages":[{"n":1,"index":0}]');
    expect((await image("u2", 0)).status).toBe(200);
  });
});

describe("PROTOCOL.md, an image inside a message", () => {
  const doc = fs.readFileSync(path.join(import.meta.dirname, "../../../packages/protocol/PROTOCOL.md"), "utf8");
  const chat = doc.slice(doc.indexOf("## Chat:"), doc.indexOf("## Records"));

  it("gives the path, the sentence and the headers the bridge answers with", async () => {
    await startPi(twoImages());
    const ok = await image("u1", 0);
    const missing = await image("u1", 9);
    expect(chat).toContain("GET /api/chat/<terminal>/rows/<row>/images/<index>");
    expect(chat).toContain(`\`Cache-Control: ${ok.headers.get("cache-control")}\``);
    expect(chat).toContain(`\`X-Content-Type-Options: ${ok.headers.get("x-content-type-options")}\``);
    expect(chat).toContain(`{"error": "${((await missing.json()) as { error: string }).error}"}`);
  });

  it("names the two fields of a user row and what makes a chip", () => {
    expect(chat).toContain("`inlineImages` (optional, absent when there are none: `[{n, index}]`)");
    expect(chat).toContain("exactly 1 to the number of image blocks");
  });
});
