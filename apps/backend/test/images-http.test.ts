// DEV-45 checkpoint 1: POST /api/images and GET /api/images/<id> against the bridge, with its image folder under /tmp.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { IMAGE_HEIC_MESSAGE, IMAGE_ID, IMAGE_TYPE_MESSAGE, MAX_IMAGE_BYTES } from "@herdr-web/protocol";
import { HOUR_MS, ImageStore } from "../src/images.js";
import { ORIGIN, imageDirIn, removeImageDir, startHarness, type Harness } from "./helpers.js";

let h: Harness;
let cookie: string;

beforeEach(async () => {
  h = await startHarness();
  cookie = await h.cookie();
});
afterEach(() => h.stop());

const ascii = (s: string): Buffer => Buffer.from(s, "latin1");
const pad = (head: Buffer, total = head.length + 64): Buffer => Buffer.concat([head, Buffer.alloc(total - head.length, 7)]);
const PNG = pad(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
const JPEG = pad(Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
const GIF = pad(ascii("GIF89a"));
const WEBP = pad(Buffer.concat([ascii("RIFF"), Buffer.from([0x40, 0, 0, 0]), ascii("WEBPVP8 ")]));
const HEIC = pad(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), ascii("ftypheic")]));
const FILES = [
  ["image/png", "png", PNG],
  ["image/jpeg", "jpg", JPEG],
  ["image/webp", "webp", WEBP],
  ["image/gif", "gif", GIF],
] as const;

interface Reply {
  status: number;
  headers: Headers;
  body: Buffer;
  json(): { id?: string; error?: string };
}

async function request(method: string, route: string, init: { type?: string | null; body?: Buffer | Uint8Array; cookie?: string | null; headers?: Record<string, string> } = {}): Promise<Reply> {
  const headers: Record<string, string> = { ...init.headers };
  if (init.type !== null && init.type !== undefined) headers["Content-Type"] = init.type;
  const c = init.cookie === undefined ? cookie : init.cookie;
  if (c) headers["Cookie"] = c;
  const res = await fetch(`${h.base}${route}`, { method, headers, ...(init.body !== undefined && { body: new Uint8Array(init.body) }) });
  const body = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, body, json: () => JSON.parse(body.toString("utf8")) as { id?: string; error?: string } };
}
const upload = (type: string | null, body: Buffer, extra: Parameters<typeof request>[2] = {}) => request("POST", "/api/images", { type, body, ...extra });
const stored = (): string[] => fs.readdirSync(h.images.dir);

describe("POST /api/images", () => {
  it.each(FILES)("takes a %s, writes it as <id>.%s with mode 0600, and answers its id", async (type, ext, bytes) => {
    const res = await upload(type, bytes);
    expect(res.status).toBe(200);
    const { id } = res.json();
    expect(id).toMatch(IMAGE_ID);
    expect(id!.endsWith(`.${ext}`)).toBe(true);
    const file = path.join(h.images.dir, id!);
    expect(fs.readFileSync(file).equals(bytes)).toBe(true);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(stored()).toEqual([id]);
  });

  it("gives every upload an id of its own", async () => {
    const ids = new Set<string>();
    for (let i = 0; i < 5; i++) ids.add((await upload("image/png", PNG)).json().id!);
    expect(ids.size).toBe(5);
  });

  it("takes the type in any case and with parameters", async () => {
    expect((await upload("IMAGE/PNG", PNG)).status).toBe(200);
    expect((await upload("image/png; charset=binary", PNG)).status).toBe(200);
  });

  it("refuses a type that the bytes do not agree with: a JPEG called a PNG, a PNG called a GIF", async () => {
    for (const [type, bytes] of [["image/png", JPEG], ["image/gif", PNG], ["image/webp", GIF], ["image/jpeg", WEBP]] as const) {
      const res = await upload(type, bytes);
      expect([res.status, res.json().error], `${type} for the wrong bytes`).toEqual([415, IMAGE_TYPE_MESSAGE]);
    }
    expect(stored()).toEqual([]);
  });

  it("refuses bytes that are not an image at all, under every type it takes", async () => {
    for (const [type] of FILES) {
      for (const body of [ascii("<html><script>alert(1)</script></html>"), ascii('<svg xmlns="http://www.w3.org/2000/svg"/>'), Buffer.alloc(0), Buffer.from([0x89])]) {
        const res = await upload(type, body);
        expect([res.status, res.json().error], `${type}, ${body.length} bytes`).toEqual([415, IMAGE_TYPE_MESSAGE]);
      }
    }
    expect(stored()).toEqual([]);
  });

  it.each(["image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence", "IMAGE/HEIC"])("refuses %s with the HEIC sentence, before it reads the file", async (type) => {
    const res = await upload(type, HEIC);
    expect([res.status, res.json().error]).toEqual([415, IMAGE_HEIC_MESSAGE]);
    expect(IMAGE_HEIC_MESSAGE).toBe("HEIC images can't be sent. Export it as JPEG or PNG.");
    expect(stored()).toEqual([]);
  });

  it("refuses a HEIC file under any other name, by its bytes", async () => {
    for (const type of ["image/png", "image/jpeg", "image/webp", "image/gif"]) {
      const res = await upload(type, HEIC);
      expect([res.status, res.json().error], type).toEqual([415, IMAGE_HEIC_MESSAGE]);
    }
    expect(stored()).toEqual([]);
  });

  it.each(["image/svg+xml", "image/bmp", "image/avif", "image/tiff", "application/octet-stream", "application/json", "text/plain", "text/html", "multipart/form-data", "png", ""])("refuses the type %j with the sentence for the other types", async (type) => {
    const res = await upload(type, PNG);
    expect([res.status, res.json().error]).toEqual([415, IMAGE_TYPE_MESSAGE]);
    expect(IMAGE_TYPE_MESSAGE).toBe("Only PNG, JPEG, WebP and GIF images can be sent.");
    expect(stored()).toEqual([]);
  });

  it("refuses a request with no type at all", async () => {
    const res = await request("POST", "/api/images", { body: new Uint8Array(PNG), type: null, headers: { "Content-Type": "" } });
    expect(res.status).toBe(415);
  });

  it("takes a file of exactly 20 MB", async () => {
    const big = pad(PNG, MAX_IMAGE_BYTES);
    const res = await upload("image/png", big);
    expect(res.status).toBe(200);
    expect(fs.statSync(path.join(h.images.dir, res.json().id!)).size).toBe(MAX_IMAGE_BYTES);
  }, 30_000);

  it("refuses a file of 20 MB and 1 byte with 413 and its sentence, and keeps nothing", async () => {
    const big = pad(PNG, MAX_IMAGE_BYTES + 1);
    const res = await upload("image/png", big);
    expect([res.status, res.json().error]).toEqual([413, "This image is over 20 MB."]);
    expect(stored()).toEqual([]);
  }, 30_000);

  it("refuses 20 MB and more sent in chunks with no length given, too", async () => {
    const port = Number(new URL(h.base).port);
    const result = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, method: "POST", path: "/api/images", headers: { "Content-Type": "image/png", Cookie: cookie, "Transfer-Encoding": "chunked" } }, (res) => {
        let body = "";
        res.on("data", (d: Buffer) => (body += d.toString()));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on("error", reject);
      req.write(PNG);
      const chunk = Buffer.alloc(1024 * 1024, 1);
      for (let i = 0; i < 21; i++) req.write(chunk);
      req.end();
    });
    expect(result.status).toBe(413);
    expect(JSON.parse(result.body)).toEqual({ error: "This image is over 20 MB." });
    expect(stored()).toEqual([]);
  }, 30_000);

  it("keeps the limits of the JSON routes as they were: 20 MB is for images alone", async () => {
    const big = JSON.stringify({ terminal: "t1", text: "x".repeat(1_200_000) });
    const res = await request("POST", "/api/chat/send", { type: "application/json", body: Buffer.from(big) });
    expect(res.status).toBe(413);
    const small = JSON.stringify({ terminal: "t1", pad: "x".repeat(5000) });
    expect((await request("POST", "/api/ops/kill", { type: "application/json", body: Buffer.from(small) })).status).toBe(413);
  });

  it("needs the cookie: without one, with a bad one, and before it looks at the type", async () => {
    for (const c of [null, "herdr_web_session=nonsense"]) {
      expect((await upload("image/png", PNG, { cookie: c })).status).toBe(401);
      expect((await upload("text/plain", PNG, { cookie: c })).status).toBe(401);
    }
    expect(stored()).toEqual([]);
  });

  it("refuses a foreign Origin with 403 even with the cookie, and takes the allowed one, which gets the CORS headers", async () => {
    const refused = await upload("image/png", PNG, { headers: { Origin: "http://evil.example" } });
    expect([refused.status, refused.json().error]).toEqual([403, "origin not allowed"]);
    expect(refused.headers.get("access-control-allow-origin")).toBeNull();
    expect(stored()).toEqual([]);
    const allowed = await upload("image/png", PNG, { headers: { Origin: ORIGIN } });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(allowed.headers.get("access-control-allow-credentials")).toBe("true");
  });

  it("answers the preflight of an allowed origin, and gives a foreign one nothing", async () => {
    const ask = (origin: string) => fetch(`${h.base}/api/images`, { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" } });
    const ok = await ask(ORIGIN);
    expect(ok.status).toBe(204);
    expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(ok.headers.get("access-control-allow-headers")).toBe("Content-Type");
    expect((await ask("http://evil.example")).headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("GET /api/images/<id>", () => {
  it.each(FILES)("gives a %s back as it was sent, with its type, nosniff and a private cache", async (type, _ext, bytes) => {
    const id = (await upload(type, bytes)).json().id!;
    const res = await request("GET", `/api/images/${id}`);
    expect(res.status).toBe(200);
    expect(res.body.equals(bytes)).toBe(true);
    expect(res.headers.get("content-type")).toBe(type);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private");
    expect(res.headers.get("content-length")).toBe(String(bytes.length));
  });

  it("needs the cookie", async () => {
    const id = (await upload("image/png", PNG)).json().id!;
    expect((await request("GET", `/api/images/${id}`, { cookie: null })).status).toBe(401);
    expect((await request("GET", `/api/images/${id}`, { cookie: "herdr_web_session=nonsense" })).status).toBe(401);
    expect((await request("GET", `/api/images/nope`, { cookie: null })).status).toBe(401);
  });

  it("sends the CORS headers to an allowed origin, so the web app may fetch it", async () => {
    const id = (await upload("image/png", PNG)).json().id!;
    const res = await request("GET", `/api/images/${id}`, { headers: { Origin: ORIGIN } });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
  });

  it("says 404 \"This image has expired.\" for an id that matches and has no file", async () => {
    const res = await request("GET", `/api/images/${"A".repeat(22)}.png`);
    expect([res.status, res.json().error]).toEqual([404, "This image has expired."]);
  });

  it("says the same for a file that is past its lifetime but not swept yet", async () => {
    const id = (await upload("image/png", PNG)).json().id!;
    const file = path.join(h.images.dir, id);
    const old = (Date.now() - 49 * HOUR_MS) / 1000;
    fs.utimesSync(file, old, old);
    const res = await request("GET", `/api/images/${id}`);
    expect([res.status, res.json().error]).toEqual([404, "This image has expired."]);
    expect(fs.existsSync(file)).toBe(true); // the sweep deletes it, not the request
    expect(h.images.sweep()).toBe(1);
    expect(fs.existsSync(file)).toBe(false);
    expect((await request("GET", `/api/images/${id}`)).status).toBe(404);
  });

  it("serves the file the whole lifetime and not a moment longer", async () => {
    const id = (await upload("image/png", PNG)).json().id!;
    const file = path.join(h.images.dir, id);
    const mtime = fs.statSync(file).mtimeMs;
    const at = (ms: number) => fs.utimesSync(file, ms / 1000, ms / 1000);
    at(Date.now() - 48 * HOUR_MS + 60_000);
    expect((await request("GET", `/api/images/${id}`)).status).toBe(200);
    at(Date.now() - 48 * HOUR_MS - 60_000);
    expect((await request("GET", `/api/images/${id}`)).status).toBe(404);
    expect(mtime).toBeGreaterThan(0);
  });

  it.each([
    "abc",
    "x.png",
    `${"A".repeat(21)}.png`,
    `${"A".repeat(23)}.png`,
    `${"A".repeat(22)}.heic`,
    `${"A".repeat(22)}.PNG`,
    `${"A".repeat(22)}`,
    `${"A".repeat(22)}.png.png`,
    `${"A".repeat(22)}.png%00`,
    "..%2F..%2Fetc%2Fpasswd",
    "%2e%2e%2f%2e%2e%2fetc%2fpasswd",
    `..%2F${"A".repeat(22)}.png`,
    `${"A".repeat(10)}%2F${"A".repeat(11)}.png`,
    "%2Fetc%2Fpasswd",
  ])("says 400 for the id %s, and looks at no file", async (id) => {
    const res = await request("GET", `/api/images/${id}`);
    expect(res.status).toBe(400);
    expect(res.json().error).toBe("Bad request: id: not an image id.");
  });

  it("never reaches a file outside the folder by a path with ../ in it", async () => {
    const outside = path.join(path.dirname(h.images.dir), `${"B".repeat(22)}.png`);
    fs.writeFileSync(outside, PNG);
    try {
      for (const p of [`/api/images/../${path.basename(outside)}`, `/api/images/..%2F${path.basename(outside)}`, `/api/images/%2e%2e/${path.basename(outside)}`]) {
        const res = await request("GET", p);
        expect([400, 404], p).toContain(res.status);
        expect(res.body.equals(PNG), p).toBe(false);
      }
      // sent as the raw path of a request line, not tidied by a URL parser
      const raw = await new Promise<{ status: number; body: Buffer }>((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port: Number(new URL(h.base).port), method: "GET", path: `/api/images/../${path.basename(outside)}`, headers: { Cookie: cookie } }, (res) => {
          const parts: Buffer[] = [];
          res.on("data", (d: Buffer) => parts.push(d));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts) }));
        });
        req.on("error", reject);
        req.end();
      });
      expect(raw.body.equals(PNG)).toBe(false);
    } finally {
      fs.unlinkSync(outside);
    }
  });

  it("does not follow a link in the folder that carries an id's name", async () => {
    const outside = path.join(path.dirname(h.images.dir), `${"C".repeat(22)}.png`);
    fs.writeFileSync(outside, "secret");
    const name = `${"D".repeat(22)}.png`;
    fs.symlinkSync(outside, path.join(h.images.dir, name));
    try {
      const res = await request("GET", `/api/images/${name}`);
      expect(res.status).toBe(404);
      expect(res.body.toString()).not.toContain("secret");
    } finally {
      fs.unlinkSync(outside);
      fs.unlinkSync(path.join(h.images.dir, name));
    }
  });

  it("does not take a POST at an id", async () => {
    const id = (await upload("image/png", PNG)).json().id!;
    const res = await request("POST", `/api/images/${id}`, { type: "image/png", body: PNG });
    expect(res.status).toBe(404);
  });
});

describe("when images are off", () => {
  it("answers every request with 503 and why, to a signed-in caller; a stranger is still turned away with 401", async () => {
    const dir = imageDirIn();
    fs.chmodSync(dir, 0o755);
    const off = await startHarness({ images: ImageStore.open({ dir, ttlMs: 48 * HOUR_MS }) });
    try {
      const c = await off.cookie();
      const reason = off.images.offReason!;
      expect(reason).toContain("can be entered by other users");
      const post = await fetch(`${off.base}/api/images`, { method: "POST", headers: { "Content-Type": "image/png", Cookie: c }, body: new Uint8Array(PNG) });
      expect(post.status).toBe(503);
      expect(await post.json()).toEqual({ error: `Images are off: ${reason}.` });
      const get = await fetch(`${off.base}/api/images/${"A".repeat(22)}.png`, { headers: { Cookie: c } });
      expect(get.status).toBe(503);
      expect(await get.json()).toEqual({ error: `Images are off: ${reason}.` });
      // 503 comes before the type is looked at, and 401 before 503
      const bad = await fetch(`${off.base}/api/images`, { method: "POST", headers: { "Content-Type": "text/plain", Cookie: c }, body: "x" });
      expect(bad.status).toBe(503);
      expect((await fetch(`${off.base}/api/images`, { method: "POST", headers: { "Content-Type": "image/png" }, body: new Uint8Array(PNG) })).status).toBe(401);
      expect(fs.readdirSync(dir)).toEqual([]);
    } finally {
      await off.stop();
      fs.chmodSync(dir, 0o700);
      removeImageDir(dir);
    }
  });

  it("is what a bridge made without a store has", async () => {
    const bare = await startHarness({ images: ImageStore.unavailable("there is no folder for them") });
    try {
      const res = await fetch(`${bare.base}/api/images`, { method: "POST", headers: { "Content-Type": "image/png", Cookie: await bare.cookie() }, body: new Uint8Array(PNG) });
      expect([res.status, await res.json()]).toEqual([503, { error: "Images are off: there is no folder for them." }]);
    } finally {
      await bare.stop();
    }
  });

  it("is what happens when a folder that passed at the start is swapped for a link: the upload is refused, nothing lands elsewhere", async () => {
    const dir = path.join(imageDirIn(), "images");
    const store = ImageStore.open({ dir, ttlMs: 48 * HOUR_MS });
    const swapped = await startHarness({ images: store });
    const elsewhere = imageDirIn();
    try {
      fs.rmdirSync(dir);
      fs.symlinkSync(elsewhere, dir);
      const res = await fetch(`${swapped.base}/api/images`, { method: "POST", headers: { "Content-Type": "image/png", Cookie: await swapped.cookie() }, body: new Uint8Array(PNG) });
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: string }).error).toMatch(/^Images are off: .* is a symbolic link, not a folder\.$/);
      expect(fs.readdirSync(elsewhere)).toEqual([]);
    } finally {
      await swapped.stop();
      fs.unlinkSync(dir);
      fs.rmdirSync(path.dirname(dir));
      fs.rmdirSync(elsewhere);
    }
  });
});
