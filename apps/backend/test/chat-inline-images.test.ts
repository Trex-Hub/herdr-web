// DEV-47 checkpoint 1: a message with images goes to pi inside the message (pi-live 0.3 `content`) when it can, and by file paths (DEV-45) when not.
import fs from "node:fs";
import path from "node:path";
import type { Terminal } from "@herdr-web/core-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionHeader, tmpDir, userEntry } from "../../../packages/agents/test/helpers.js";
import { chatPicture, type FakeConfig } from "../../../packages/agents/test/fake-pi-live.js";
import { base64Length, renumber } from "../src/inline-images.js";
import { LivePi } from "./fake-pi.js";
import { ORIGIN, startHarness, until, type Harness } from "./helpers.js";

const term = (address: string): Terminal => ({ address, argv: ["pi"], cols: 80, rows: 24, created_ms: 1, cwd: "/", state: "live", screen: "exact", labels: {}, title: "", turn: 0 });

let h: Harness;
let cookie: string;
let pi: LivePi;

const MIB = 1024 * 1024;
const eyes = { provider: "p", id: "eyes", name: "Eyes", reasoning: false, input: ["text", "image"], efforts: ["off"] };
const blind = { ...eyes, id: "blind", name: "Blind", input: ["text"] };
const silent = { provider: "p", id: "silent", name: "Silent", reasoning: false, efforts: ["off"] };
const pictureOf = (model: Record<string, unknown>) => {
  const { efforts: _efforts, ...current } = model;
  return chatPicture({ state: { ...chatPicture().state, model: current }, models: [eyes, blind, silent] });
};
/** A pi-live 0.3: it says `images`, and the model it is on reads them, unless the test says otherwise. */
const v03 = (model: Record<string, unknown> = eyes, features = ["chat", "control", "images"]): FakeConfig => ({ features, chat: pictureOf(model) });

const bytesOf = (n: number, fill = 7) => Buffer.alloc(n, fill);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("pixels")]);
async function upload(bytes: Buffer = png, ext: "png" | "jpg" | "webp" | "gif" = "png"): Promise<{ id: string; file: string }> {
  const id = await h.images.put(bytes, ext);
  return { id, file: path.join(h.images.dir, id) };
}

async function post(name: string, body: unknown) {
  const res = await fetch(`${h.base}/api/chat/${name}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}
const send = (text: string, images?: unknown) => post("send", { terminal: "t1", text, ...(images !== undefined && { images }) });
const sends = () => pi.actions.filter((a) => a["op"] === "send");
const sentLine = () => {
  const a = sends().at(-1)!;
  const { type: _type, reqId: _reqId, ...rest } = a;
  return rest;
};
const longLogs = () => h.logs.filter((l) => /sent with file paths/.test(l));

function sessionFile(): string {
  const file = path.join(tmpDir(), "session.jsonl");
  fs.writeFileSync(file, [sessionHeader, userEntry(null, "first", "u1")].map((l) => JSON.stringify(l) + "\n").join(""));
  return file;
}

async function startPi(config: FakeConfig): Promise<void> {
  pi = await LivePi.start(h.liveDir!, { terminal: "t1", file: sessionFile(), config });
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
  vi.restoreAllMocks();
  await h.stop();
  await pi?.stop();
});

describe("renumber", () => {
  const img = (n: number) => ({ n, id: `id${n}` });
  it("numbers the attached markers from 1 in the order they appear in the text, not the order of the list", () => {
    expect(renumber("[Image #2] then [Image #1]", [img(1), img(2)])).toEqual({ text: "[Image #1] then [Image #2]", order: [img(2), img(1)] });
  });
  it("closes a gap", () => {
    expect(renumber("a [Image #3] b [Image #7]", [img(7), img(3)])).toEqual({ text: "a [Image #1] b [Image #2]", order: [img(3), img(7)] });
  });
  it("is one pass: #2 becoming #1 is not turned into #2 again, and the labels are not read twice", () => {
    expect(renumber("[Image #2][Image #1][Image #2]", [img(1), img(2)])).toEqual({ text: "[Image #1][Image #2][Image #1]", order: [img(2), img(1)] });
  });
  it("keeps one number for a marker that appears twice, and one block for it", () => {
    const r = renumber("[Image #5] and again [Image #5]", [img(5)]);
    expect(r).toEqual({ text: "[Image #1] and again [Image #1]", order: [img(5)] });
  });
  it("gives one file under two numbers two labels", () => {
    const same = { n: 1, id: "same" };
    expect(renumber("[Image #2] [Image #1]", [same, { n: 2, id: "same" }])?.order).toEqual([{ n: 2, id: "same" }, same]);
  });
  it("is null when the text has a marker with no image attached", () => {
    expect(renumber("old [Image #1] new [Image #2]", [img(2)])).toBeNull();
    expect(renumber("[Image #1] [Image #99]", [img(1)])).toBeNull();
  });
  it("leaves look-alikes alone: they are not markers", () => {
    expect(renumber("[Image #1] [Image #01] [Image #100] [image #2] [Image #1 ] [Image #0]", [img(1)])).toEqual({ text: "[Image #1] [Image #01] [Image #100] [image #2] [Image #1 ] [Image #0]", order: [img(1)] });
  });
  it("is the text as it is, with no blocks, when there is no image", () => {
    expect(renumber("hello", [])).toEqual({ text: "hello", order: [] });
  });
  it("base64Length is the padded length", () => {
    for (const n of [0, 1, 2, 3, 4, 5, 6, 719_999, 720_000]) expect(base64Length(n)).toBe(bytesOf(n).toString("base64").length);
  });
});

describe("when a send carries its images in the message", () => {
  it("does, when pi-live says images, the model reads them and the message fits: the renumbered text, then the images in that order, as given", async () => {
    await startPi(v03());
    const a = await upload(bytesOf(10, 1), "png");
    const b = await upload(bytesOf(11, 2), "jpg");
    const r = await send("[Image #2] first, then [Image #1]", [{ n: 1, id: a.id }, { n: 2, id: b.id }]);
    expect(r).toEqual({ status: 200, body: { via: "agent" } });
    expect(sends()).toHaveLength(1);
    expect(sentLine()).toEqual({
      op: "send",
      content: [
        { type: "text", text: "[Image #1] first, then [Image #2]" },
        { type: "image", data: bytesOf(11, 2).toString("base64"), mimeType: "image/jpeg" },
        { type: "image", data: bytesOf(10, 1).toString("base64"), mimeType: "image/png" },
      ],
    });
    expect("text" in sends()[0]!).toBe(false);
    expect(longLogs()).toEqual([]);
  });

  it("takes the type from the stored file: .jpg is image/jpeg, and webp and gif are their own", async () => {
    await startPi(v03());
    const files = [await upload(png, "jpg"), await upload(png, "webp"), await upload(png, "gif"), await upload(png, "png")];
    await send("[Image #1][Image #2][Image #3][Image #4]", files.map((f, i) => ({ n: i + 1, id: f.id })));
    expect(sentLine()["content"].slice(1).map((b: { mimeType: string }) => b.mimeType)).toEqual(["image/jpeg", "image/webp", "image/gif", "image/png"]);
  });

  it("numbers by the text: a gap and a swap, three images, the third mentioned first", async () => {
    await startPi(v03());
    const a = await upload(bytesOf(3, 1));
    const b = await upload(bytesOf(3, 2));
    const c = await upload(bytesOf(3, 3));
    await send("see [Image #7], [Image #2], [Image #4]", [{ n: 2, id: a.id }, { n: 4, id: b.id }, { n: 7, id: c.id }]);
    const content = sentLine()["content"];
    expect(content[0]).toEqual({ type: "text", text: "see [Image #1], [Image #2], [Image #3]" });
    expect(content.slice(1).map((b: { data: string }) => Buffer.from(b.data, "base64")[0])).toEqual([3, 1, 2]);
  });

  it("sends a message of nothing but markers: its text is the markers", async () => {
    await startPi(v03());
    const a = await upload();
    const b = await upload(bytesOf(4));
    await send("[Image #2] [Image #1]", [{ n: 1, id: a.id }, { n: 2, id: b.id }]);
    expect(sentLine()["content"][0]).toEqual({ type: "text", text: "[Image #1] [Image #2]" });
    expect(sentLine()["content"]).toHaveLength(3);
  });

  it("sends a command that is not one of pi's own (a skill, a template) like any message", async () => {
    await startPi(v03());
    const a = await upload();
    await send("/review [Image #1]", [{ n: 1, id: a.id }]);
    expect(sentLine()["content"][0]).toEqual({ type: "text", text: "/review [Image #1]" });
  });

  it("sends a message with no image as text, as before", async () => {
    await startPi(v03());
    await send("just words");
    expect(sentLine()).toEqual({ op: "send", text: "just words" });
  });

  it("still refuses images with pi's own commands, and sends nothing", async () => {
    await startPi(v03());
    const a = await upload();
    expect(await send("/compact [Image #1]", [{ n: 1, id: a.id }])).toEqual({ status: 400, body: { error: "Images can't go with /compact." } });
    expect(await send("/model [Image #1]", [{ n: 1, id: a.id }])).toEqual({ status: 400, body: { error: "Images can't go with /model." } });
    expect(sends()).toEqual([]);
  });
});

describe("when a send goes by paths", () => {
  it("does when pi-live does not say images (0.2), whatever its model lists", async () => {
    await startPi(v03(eyes, ["chat", "control"]));
    const a = await upload();
    await send("see [Image #1]", [{ n: 1, id: a.id }]);
    expect(sentLine()).toEqual({ op: "send", text: `see [Image #1: ${a.file}]` });
  });

  it("does when the model takes text only", async () => {
    await startPi(v03(blind));
    const a = await upload();
    await send("see [Image #1]", [{ n: 1, id: a.id }]);
    expect(sentLine()).toEqual({ op: "send", text: `see [Image #1: ${a.file}]` });
  });

  it("does when pi-live does not say what the model takes", async () => {
    await startPi(v03(silent));
    const a = await upload();
    await send("see [Image #1]", [{ n: 1, id: a.id }]);
    expect(sentLine()).toEqual({ op: "send", text: `see [Image #1: ${a.file}]` });
  });

  it("does when a marker in the text has no image attached (a bubble's text copied back): the numbers could lie", async () => {
    await startPi(v03());
    const a = await upload();
    const read = vi.spyOn(h.images, "read");
    await send("old [Image #1] new [Image #2]", [{ n: 2, id: a.id }]);
    expect(sentLine()).toEqual({ op: "send", text: `old [Image #1] new [Image #2: ${a.file}]` });
    expect(read).not.toHaveBeenCalled();
    expect(longLogs()).toEqual([]);
  });

  it("goes inline again when the next message is whole", async () => {
    await startPi(v03());
    const a = await upload();
    await send("old [Image #1] new [Image #2]", [{ n: 2, id: a.id }]);
    await send("[Image #2]", [{ n: 2, id: a.id }]);
    expect(sends().map((s) => ("content" in s ? "content" : "text"))).toEqual(["text", "content"]);
  });
});

describe("the line to pi-live", () => {
  /** A message whose line to pi-live is `size` bytes with its newline: one image of `raw` bytes and text to make up the rest. */
  async function fitting(raw: number, size: number, id = "a1") {
    const a = await upload(bytesOf(raw));
    const line = (text: string) => JSON.stringify({ type: "action", op: "send", content: [{ type: "text", text }, { type: "image", data: bytesOf(raw).toString("base64"), mimeType: "image/png" }], reqId: id }) + "\n";
    const head = "[Image #1]";
    const text = head + "x".repeat(size - Buffer.byteLength(line(head)));
    expect(Buffer.byteLength(line(text))).toBe(size);
    return { a, text };
  }

  it("a line of 1,048,576 bytes with its newline goes inline", async () => {
    await startPi(v03());
    const { a, text } = await fitting(720_000, MIB);
    expect(text.length).toBeLessThan(100_000);
    expect((await send(text, [{ n: 1, id: a.id }])).status).toBe(200);
    expect(sentLine()["content"]).toBeDefined();
    expect(longLogs()).toEqual([]);
    expect(pi.fake.tooLong).toBe(false);
  });

  it("a line one byte longer goes by paths, with one line in the log, and pi-live keeps the connection", async () => {
    await startPi(v03());
    const { a, text } = await fitting(720_000, MIB + 1);
    expect((await send(text, [{ n: 1, id: a.id }])).status).toBe(200);
    expect(sentLine()).toEqual({ op: "send", text: text.replace("[Image #1]", `[Image #1: ${a.file}]`) });
    expect(longLogs()).toHaveLength(1);
    expect(longLogs()[0]).toMatch(/a message with 1 image is over the 1,048,576 bytes pi-live takes in a line; sent with file paths$/);
    expect(pi.fake.tooLong).toBe(false);
    // and the next, smaller message goes inline again, on the same connection
    const b = await upload(bytesOf(100));
    expect((await send("[Image #1]", [{ n: 1, id: b.id }])).status).toBe(200);
    expect(sentLine()["content"]).toBeDefined();
  });

  it("images that alone are over the line go by paths without being read, with one line in the log", async () => {
    await startPi(v03());
    const a = await upload(bytesOf(800_000));
    const b = await upload(bytesOf(10));
    const read = vi.spyOn(h.images, "read");
    expect((await send("[Image #1] [Image #2]", [{ n: 1, id: a.id }, { n: 2, id: b.id }])).status).toBe(200);
    expect(sentLine()).toEqual({ op: "send", text: `[Image #1: ${a.file}] [Image #2: ${b.file}]` });
    expect(read).not.toHaveBeenCalled();
    expect(longLogs()).toHaveLength(1);
    expect(longLogs()[0]).toMatch(/a message with 2 images is over the 1,048,576 bytes pi-live takes in a line/);
  });

  it("images that alone are exactly at the line are tried (the line is longer, and pi-live's answer is the exact one)", async () => {
    await startPi(v03());
    // the largest raw size whose base64 still fits in 1 MiB
    const raw = Math.floor((MIB / 4) * 3);
    expect(base64Length(raw)).toBeLessThanOrEqual(MIB);
    const a = await upload(bytesOf(raw));
    const read = vi.spyOn(h.images, "read");
    await send("[Image #1]", [{ n: 1, id: a.id }]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(sentLine()["text"]).toContain(a.file);
    expect(longLogs()).toHaveLength(1); // the base64 fits; with the rest of the line it does not, and the thread says so once
  });
});

describe("a file that is gone", () => {
  it("refuses with the expired sentence when the file goes between the check and the read, and sends nothing", async () => {
    await startPi(v03());
    const a = await upload();
    vi.spyOn(h.images, "read").mockResolvedValueOnce(null);
    expect(await send("[Image #4]", [{ n: 4, id: a.id }])).toEqual({ status: 409, body: { error: "Image #4 has expired. Remove it and attach it again." } });
    expect(sends()).toEqual([]);
  });

  it("refuses with the expired sentence when the file goes after the check of the markers and before the size is taken", async () => {
    await startPi(v03());
    const a = await upload();
    const find = h.images.find.bind(h.images);
    let calls = 0;
    vi.spyOn(h.images, "find").mockImplementation((id) => (++calls === 1 ? find(id) : null)); // the first look is the check of the markers
    expect(await send("[Image #3]", [{ n: 3, id: a.id }])).toEqual({ status: 409, body: { error: "Image #3 has expired. Remove it and attach it again." } });
    expect(sends()).toEqual([]);
  });

  it("refuses with the expired sentence for a file that has already gone, as for paths", async () => {
    await startPi(v03());
    const a = await upload();
    fs.unlinkSync(a.file);
    expect(await send("[Image #1]", [{ n: 1, id: a.id }])).toEqual({ status: 409, body: { error: "Image #1 has expired. Remove it and attach it again." } });
    expect(sends()).toEqual([]);
  });
});

describe("ImageStore.read", () => {
  it("gives the bytes and the type of a file that is there, and null for one that is gone or past its lifetime", async () => {
    const a = await upload(bytesOf(5, 9), "webp");
    expect(await h.images.read(a.id)).toEqual({ bytes: bytesOf(5, 9), type: "image/webp" });
    fs.unlinkSync(a.file);
    expect(await h.images.read(a.id)).toBeNull();
    expect(await h.images.read("not-an-id.png")).toBeNull();
  });

  it("is null when the file goes between the look and the read, and any other failure to read is a failure", async () => {
    const a = await upload(bytesOf(5));
    const read = vi.spyOn(fs.promises, "readFile");
    read.mockRejectedValueOnce(Object.assign(new Error("gone"), { code: "ENOENT" }));
    expect(await h.images.read(a.id)).toBeNull();
    read.mockRejectedValueOnce(Object.assign(new Error("no"), { code: "EACCES" }));
    await expect(h.images.read(a.id)).rejects.toThrow("no");
  });
});

describe("what a model can see (capabilities)", () => {
  it("lists images as true, false or null from what pi-live says", async () => {
    await startPi(v03());
    const caps = h.chat.thread("t1")!.snapshot().capabilities;
    expect(caps.models?.list.map((m) => [m.id, m.images])).toEqual([["p/eyes", true], ["p/blind", false], ["p/silent", null]]);
  });

  it("is null for every model of a pi-live that does not say (0.2)", async () => {
    await startPi({ chat: chatPicture() });
    expect(h.chat.thread("t1")!.snapshot().capabilities.models?.list.map((m) => m.images)).toEqual([null]);
  });
});
