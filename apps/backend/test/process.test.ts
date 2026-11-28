// Tester's cases for DEV-21: the bridge as a real process (built dist), against a stand-in core.
// HC_SOCKET always points into a temp dir, so no real or scratch core is ever touched.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { RawCore } from "../../../packages/core-client/test/raw-core.js";
import { chatPicture } from "../../../packages/agents/test/fake-pi-live.js";
import { sessionHeader, tmpDir, userEntry } from "../../../packages/agents/test/helpers.js";
import { LivePi } from "./fake-pi.js";
import { assertImageDirUnderTmp, assertLiveDirUnderTmp, liveDirIn, openSocket } from "./helpers.js";

const PASSPHRASE = "test passphrase";
const bridgeDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const entry = path.join(bridgeDir, "dist", "index.js");

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

async function until(cond: () => boolean | Promise<boolean>, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 20));
  }
}

interface Running {
  child: ChildProcess;
  out: () => string;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

let running: Running[] = [];
let core: RawCore | undefined;

function run(env: Record<string, string>): Running {
  // The pi-live folder goes under /tmp too (checked): left to its default the bridge would watch ~/.pi/agent/live, where real pis accept control.
  const live = liveDirIn("hw-pr-");
  // The image folder too, beside it: left to its default the bridge would keep images in `<tmpdir>/herdr-web-images-<uid>`, your own.
  // herdr-app's shared.json too: a file beside it, never the real one under ~/.config.
  const childEnv = { PATH: process.env["PATH"] ?? "", HERDR_WEB_PASSPHRASE: PASSPHRASE, HC_SOCKET: path.join(core?.dir ?? "/nonexistent", "none.sock"), PI_LIVE_DIR: live, HW_HERDR_APP_SHARED: path.join(live, "herdr-app-shared.json"), HERDR_WEB_IMAGE_DIR: path.join(live, "images"), ...env };
  assertLiveDirUnderTmp(childEnv);
  assertImageDirUnderTmp(childEnv);
  const child = spawn(process.execPath, [entry], {
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let buf = "";
  child.stdout.on("data", (d: Buffer) => (buf += d.toString()));
  child.stderr.on("data", (d: Buffer) => (buf += d.toString()));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => child.on("exit", (code, signal) => r({ code, signal })));
  const r = { child, out: () => buf, exited };
  running.push(r);
  return r;
}

const cookies = new Map<number, string>();

/** Sign in once per port (`/terminals` needs the cookie) and send it with every request. */
async function get(port: number, p: string): Promise<{ status: number; body: any }> {
  if (p !== "/health" && !cookies.has(port)) {
    const login = await fetch(`http://127.0.0.1:${port}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passphrase: PASSPHRASE }),
    });
    cookies.set(port, (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "");
  }
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { headers: { Cookie: cookies.get(port) ?? "" } });
  return { status: res.status, body: await res.json() };
}

beforeAll(() => {
  // `pnpm test` builds dependencies, not this package: build it here so the test runs what `start` runs.
  execFileSync(process.execPath, [path.join(bridgeDir, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.build.json"], { cwd: bridgeDir });
}, 60_000);

afterEach(async () => {
  for (const r of running) {
    r.child.kill("SIGKILL");
    await r.exited;
  }
  running = [];
  await core?.dispose();
  core = undefined;
});

describe("bridge process", () => {
  it("listens on 127.0.0.1 only: not on a LAN address, not on ::1", async () => {
    const port = await freePort();
    const b = run({ PORT: String(port) });
    await until(() => b.out().includes("bridge listening"));
    expect(b.out()).toContain(`http://127.0.0.1:${port}`);
    const lan = Object.values(networkInterfaces())
      .flat()
      .find((i) => i && i.family === "IPv4" && !i.internal)?.address;
    const tryConnect = (host: string) =>
      new Promise<string>((resolve) => {
        const s = net.createConnection({ host, port, timeout: 1000 });
        s.on("connect", () => (s.destroy(), resolve("connected")));
        s.on("timeout", () => (s.destroy(), resolve("timeout")));
        s.on("error", (e: NodeJS.ErrnoException) => resolve(e.code ?? "error"));
      });
    expect(await tryConnect("127.0.0.1")).toBe("connected");
    expect(await tryConnect("::1")).not.toBe("connected");
    if (lan) expect(await tryConnect(lan)).not.toBe("connected");
  });

  it("serves /health and /terminals while core is absent, saying it is reconnecting", async () => {
    const port = await freePort();
    run({ PORT: String(port) });
    await until(async () => (await fetch(`http://127.0.0.1:${port}/health`).catch(() => null))?.ok === true);
    const health = await get(port, "/health");
    expect(health.body).toMatchObject({ core: null, seq: null });
    await until(async () => (await get(port, "/health")).body.connection === "reconnecting");
    const terminals = await get(port, "/terminals");
    expect(terminals.status).toBe(200);
    expect(terminals.body).toMatchObject({ terminals: [], machines: [], seq: null, hidden_finished: 0 });
  });

  it("follows a core: lists its terminals, applies an event, survives core stopping and returning", async () => {
    core = new RawCore();
    core.seq = 7;
    core.terminals = [{ address: "t1", argv: ["sh"], cols: 80, rows: 24, created_ms: 1, cwd: "/", state: "live", screen: "exact", labels: {} }];
    await core.listen();
    const port = await freePort();
    run({ PORT: String(port), HC_SOCKET: core.path });
    await until(async () => (await get(port, "/health").catch(() => ({ body: {} as any }))).body.connection === "connected");
    expect((await get(port, "/health")).body).toMatchObject({ core: { name: "raw", version: "9.9.9" }, seq: 7 });
    expect((await get(port, "/terminals")).body.terminals.map((t: { address: string }) => t.address)).toEqual(["t1"]);

    core.last.event(8, "labels", "t1", { labels: { a: "b" } });
    await until(async () => (await get(port, "/terminals")).body.terminals[0].labels.a === "b");
    expect((await get(port, "/health")).body.seq).toBe(8);

    await core.stop();
    await until(async () => (await get(port, "/health")).body.connection === "reconnecting");
    core.seq = 1;
    core.terminals = [];
    await core.listen();
    await until(async () => (await get(port, "/health")).body.connection === "connected", 8000);
    expect((await get(port, "/terminals")).body).toMatchObject({ terminals: [], seq: 1 });
  });

  it("exits 0 on SIGTERM and on SIGINT", async () => {
    for (const sig of ["SIGTERM", "SIGINT"] as const) {
      const b = run({ PORT: String(await freePort()) });
      await until(() => b.out().includes("bridge listening"));
      b.child.kill(sig);
      const t0 = Date.now();
      expect((await b.exited).code).toBe(0);
      expect(Date.now() - t0).toBeLessThan(2000);
    }
  });

  it.each(["abc", "70000", "-1", "1.5"])("refuses PORT=%s and exits 1", async (value) => {
    const b = run({ PORT: value });
    expect((await b.exited).code).toBe(1);
    expect(b.out()).toContain("invalid PORT");
  });

  it("makes its image folder with mode 700, says where and for how long, and takes an upload", async () => {
    const port = await freePort();
    const dir = path.join(liveDirIn("hw-pi-"), "images");
    const b = run({ PORT: String(port), HERDR_WEB_IMAGE_DIR: dir, HERDR_WEB_IMAGE_TTL_HOURS: "0.5" });
    await until(() => b.out().includes("bridge listening"));
    expect(b.out()).toContain(`images: keeping uploads for 0.5 hours in ${fs.realpathSync(dir)}`);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    await get(port, "/terminals"); // signs in
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const res = await fetch(`http://127.0.0.1:${port}/api/images`, { method: "POST", headers: { "Content-Type": "image/png", Cookie: cookies.get(port) ?? "" }, body: png });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    expect(fs.readFileSync(path.join(dir, id)).equals(png)).toBe(true);
    expect(fs.statSync(path.join(dir, id)).mode & 0o777).toBe(0o600);
  });

  it("starts with images off, and says why, when the image folder is a symbolic link", async () => {
    const port = await freePort();
    const base = liveDirIn("hw-pi-");
    const target = path.join(base, "elsewhere");
    fs.mkdirSync(target, { mode: 0o700 });
    const link = path.join(base, "images");
    fs.symlinkSync(target, link);
    const b = run({ PORT: String(port), HERDR_WEB_IMAGE_DIR: link });
    await until(() => b.out().includes("bridge listening"));
    expect(b.out()).toContain("images: off, ");
    expect(b.out()).toContain("is a symbolic link");
    await get(port, "/terminals");
    const res = await fetch(`http://127.0.0.1:${port}/api/images`, { method: "POST", headers: { "Content-Type": "image/png", Cookie: cookies.get(port) ?? "" }, body: Buffer.from([0x89]) });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toMatch(/^Images are off: .* is a symbolic link, not a folder\.$/);
  });

  /** The chat row of the first message of a session file, as a browser subscribed to terminal t1 of the running bridge hears it. */
  async function firstRow(port: number, live: string, text: string): Promise<Record<string, any>> {
    const file = path.join(tmpDir(), "session.jsonl");
    fs.writeFileSync(file, [sessionHeader, userEntry(null, text, "u1")].map((l) => JSON.stringify(l) + "\n").join(""));
    // a pid that is there: the bridge asks whether the process is alive
    const pi = await LivePi.start(live, { terminal: "t1", file, pid: process.pid, config: { chat: chatPicture() } });
    const client = await openSocket({ port }, { Origin: "http://localhost:3000", Cookie: cookies.get(port) ?? "" });
    try {
      await until(() => client.messages.some((m) => m.type === "snapshot"));
      await until(() => pi.hellos > 0, 15_000); // the bridge finds the pi on its next look at the folder
      client.send(JSON.stringify({ type: "chat.subscribe", terminal: "t1" }));
      await until(() => client.messages.some((m) => m.type === "chat.snapshot"));
      const snapshot = client.messages.find((m) => m.type === "chat.snapshot") as { snapshot: { rows: Record<string, any>[] } };
      return snapshot.snapshot.rows[0]!;
    } finally {
      client.close();
      await pi.stop();
    }
  }
  const t1 = { address: "t1", argv: ["pi"], cols: 80, rows: 24, created_ms: 1, cwd: "/", state: "live", screen: "exact", labels: {} };

  it("shows a message's image path in a chat row as the image it is, when its folder is on", async () => {
    core = new RawCore();
    core.terminals = [t1 as never];
    await core.listen();
    const port = await freePort();
    const live = liveDirIn("hw-pi-");
    const dir = path.join(liveDirIn("hw-pi-"), "images");
    const b = run({ PORT: String(port), HC_SOCKET: core.path, PI_LIVE_DIR: live, HERDR_WEB_IMAGE_DIR: dir });
    await until(() => b.out().includes("bridge listening"));
    await get(port, "/terminals"); // signs in
    const upload = await fetch(`http://127.0.0.1:${port}/api/images`, { method: "POST", headers: { "Content-Type": "image/png", Cookie: cookies.get(port) ?? "" }, body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]) });
    const { id } = (await upload.json()) as { id: string };
    const row = await firstRow(port, live, `see [Image #1: ${path.join(fs.realpathSync(dir), id)}]`);
    expect(row).toMatchObject({ kind: "user", text: "see [Image #1]", imageIds: [{ n: 1, id }] });
    expect(row.imageIds[0].expiresAt).toBeGreaterThan(Date.now());
  }, 30_000);

  it("shows the path as it was written when images are off", async () => {
    core = new RawCore();
    core.terminals = [t1 as never];
    await core.listen();
    const port = await freePort();
    const live = liveDirIn("hw-pi-");
    const base = liveDirIn("hw-pi-");
    const target = path.join(base, "elsewhere");
    fs.mkdirSync(target, { mode: 0o700 });
    const link = path.join(base, "images");
    fs.symlinkSync(target, link);
    const b = run({ PORT: String(port), HC_SOCKET: core.path, PI_LIVE_DIR: live, HERDR_WEB_IMAGE_DIR: link });
    await until(() => b.out().includes("bridge listening"));
    await get(port, "/terminals");
    const text = `see [Image #1: ${target}/${"A".repeat(22)}.png]`;
    const row = await firstRow(port, live, text);
    expect(row).toMatchObject({ kind: "user", text });
    expect("imageIds" in row).toBe(false);
  }, 30_000);

  it.each(["0", "-1", "abc", "1e3", "Infinity"])("refuses HERDR_WEB_IMAGE_TTL_HOURS=%s and exits 1", async (value) => {
    const b = run({ PORT: String(await freePort()), HERDR_WEB_IMAGE_TTL_HOURS: value });
    expect((await b.exited).code).toBe(1);
    expect(b.out()).toContain("invalid HERDR_WEB_IMAGE_TTL_HOURS");
  });

  it("exits 1 with a message when the port is taken", async () => {
    const busy = net.createServer();
    await new Promise<void>((r) => busy.listen(0, "127.0.0.1", r));
    const port = (busy.address() as net.AddressInfo).port;
    try {
      const b = run({ PORT: String(port) });
      expect((await b.exited).code).toBe(1);
      expect(b.out()).toMatch(/EADDRINUSE/);
    } finally {
      busy.close();
    }
  });
});

describe("defects", () => {
  it("an empty PORT should not bind a random port (:0)", async () => {
    const b = run({ PORT: "" });
    await Promise.race([until(() => b.out().includes("bridge listening")), b.exited]);
    expect(b.out()).not.toContain("127.0.0.1:0");
  });

  it("stop on SIGTERM should be quick even when core never answers hello", async () => {
    core = new RawCore();
    core.silentHello = true;
    await core.listen();
    const b = run({ PORT: String(await freePort()), HC_SOCKET: core.path });
    await until(() => core!.connections.length === 1);
    const t0 = Date.now();
    b.child.kill("SIGTERM");
    await b.exited;
    expect(Date.now() - t0).toBeLessThan(1000);
  }, 15_000);
});
