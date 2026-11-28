// DEV-45 checkpoint 1: the image folder (its checks, its files, its sweep) and how a file's bytes are told apart.
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IMAGE_ID } from "@herdr-web/protocol";
import { HOUR_MS, ImageStore, SWEEP_EVERY_MS, imagesOffMessage, sniff } from "../src/images.js";
import { OperationFailure } from "../src/operations.js";

const TTL = 48 * HOUR_MS;
const made: string[] = [];

/** A folder under /tmp of the kind the store accepts (mkdtemp makes it 0700). */
function folder(): string {
  const d = fs.mkdtempSync("/tmp/hw-is-");
  made.push(d);
  return d;
}

/** Only what a test made: files and links, then the folders (rmdir fails on one that is not empty). */
function cleanUp(dir: string): void {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.lstatSync(p).isDirectory()) cleanUp(p);
    else fs.unlinkSync(p);
  }
  fs.rmdirSync(dir);
}

afterEach(() => {
  vi.useRealTimers();
  for (const d of made.splice(0)) if (fs.existsSync(d)) cleanUp(d);
});

/** An id-shaped name. */
const name = (n: number, ext = "png"): string => `${String(n).padStart(22, "A")}.${ext}`;
const touch = (dir: string, file: string, mtimeMs: number): string => {
  const p = path.join(dir, file);
  fs.writeFileSync(p, "x", { mode: 0o600 });
  fs.utimesSync(p, mtimeMs / 1000, mtimeMs / 1000);
  return p;
};

describe("the folder's checks", () => {
  it("accepts a real folder of its own user that only that user can enter, logs where and for how long, and gives its real path", () => {
    const dir = folder();
    const logs: string[] = [];
    const store = ImageStore.open({ dir, ttlMs: TTL, log: (l) => logs.push(l) });
    expect(store.offReason).toBeNull();
    expect(store.dir).toBe(fs.realpathSync(dir));
    expect(logs).toEqual([`images: keeping uploads for 48 hours in ${fs.realpathSync(dir)}`]);
  });

  it("says fractions of an hour as they are", () => {
    const logs: string[] = [];
    ImageStore.open({ dir: folder(), ttlMs: 0.5 * HOUR_MS, log: (l) => logs.push(l) });
    expect(logs[0]).toContain("for 0.5 hours");
  });

  it("makes a missing folder, with mode 700, parents and all", () => {
    const root = folder();
    const dir = path.join(root, "a", "images");
    const store = ImageStore.open({ dir, ttlMs: TTL });
    expect(store.offReason).toBeNull();
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
  });

  it("turns images off for a symbolic link, even one to a folder that would pass", () => {
    const root = folder();
    const target = path.join(root, "target");
    fs.mkdirSync(target, { mode: 0o700 });
    const link = path.join(root, "images");
    fs.symlinkSync(target, link);
    const logs: string[] = [];
    const store = ImageStore.open({ dir: link, ttlMs: TTL, log: (l) => logs.push(l) });
    expect(store.offReason).toBe(`${link} is a symbolic link, not a folder`);
    expect(logs).toEqual([`images: off, ${link} is a symbolic link, not a folder`]);
  });

  it.each(["755", "750", "705", "770", "777", "701"])("turns images off for a folder with mode %s", (octal) => {
    const mode = parseInt(octal, 8);
    const dir = folder();
    fs.chmodSync(dir, mode);
    const logs: string[] = [];
    const store = ImageStore.open({ dir, ttlMs: TTL, log: (l) => logs.push(l) });
    expect(store.offReason).toBe(`${dir} can be entered by other users (mode ${mode.toString(8)}, it must be 700)`);
    expect(logs).toHaveLength(1);
  });

  it("turns images off for a folder that belongs to another user", () => {
    const dir = folder();
    const store = ImageStore.open({ dir, ttlMs: TTL, uid: process.getuid!() + 1 });
    expect(store.offReason).toBe(`${dir} belongs to another user`);
  });

  it("turns images off for a file where the folder should be", () => {
    const root = folder();
    const file = path.join(root, "images");
    fs.writeFileSync(file, "x");
    expect(ImageStore.open({ dir: file, ttlMs: TTL }).offReason).toBe(`${file} is not a folder`);
  });

  it("turns images off when the folder cannot be made (a parent that cannot be written to)", () => {
    const root = folder();
    fs.chmodSync(root, 0o500);
    try {
      const dir = path.join(root, "images");
      const reason = ImageStore.open({ dir, ttlMs: TTL }).offReason;
      // root can write anywhere: there the folder is made, and passes
      expect(reason).toBe(process.getuid!() === 0 ? null : `the folder ${dir} cannot be made (EACCES)`);
    } finally {
      fs.chmodSync(root, 0o700);
    }
  });

  it("turns images off when the folder cannot be looked at (a parent that is a file)", () => {
    const root = folder();
    const file = path.join(root, "file");
    fs.writeFileSync(file, "x");
    const dir = path.join(file, "images");
    expect(ImageStore.open({ dir, ttlMs: TTL }).offReason).toBe(`the folder ${dir} cannot be read (ENOTDIR)`);
  });

  it("a store that is off finds nothing, refuses a write with a 503 and a sentence, and sweeps nothing", async () => {
    const dir = folder();
    fs.chmodSync(dir, 0o755);
    const old = touch(dir, name(1), 0);
    const store = ImageStore.open({ dir, ttlMs: TTL });
    expect(store.find(name(1))).toBeNull();
    expect(store.sweep()).toBe(0);
    store.start();
    expect(fs.existsSync(old)).toBe(true);
    const failure = await store.put(Buffer.from("x"), "png").catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(OperationFailure);
    expect(failure).toMatchObject({ status: 503, message: imagesOffMessage(store.offReason!) });
    expect(failure).toMatchObject({ message: expect.stringMatching(/^Images are off: .+\.$/) });
    store.stop();
  });

  it("an off store made by `unavailable` logs its reason once and is off", () => {
    const logs: string[] = [];
    const store = ImageStore.unavailable("there is no folder for them", (l) => logs.push(l));
    expect(store.offReason).toBe("there is no folder for them");
    expect(logs).toEqual(["images: off, there is no folder for them"]);
  });

  it("checks the folder again before each write: one that has gone is made again, one that became a link turns the write down", async () => {
    const root = folder();
    const dir = path.join(root, "images");
    const store = ImageStore.open({ dir, ttlMs: TTL });
    const first = await store.put(Buffer.from("one"), "png");
    fs.unlinkSync(path.join(store.dir, first));
    fs.rmdirSync(dir);
    const second = await store.put(Buffer.from("two"), "png");
    expect(fs.readFileSync(path.join(dir, second), "utf8")).toBe("two");
    // swapped for a link to somewhere else
    const elsewhere = path.join(root, "elsewhere");
    fs.mkdirSync(elsewhere, { mode: 0o700 });
    fs.unlinkSync(path.join(dir, second));
    fs.rmdirSync(dir);
    fs.symlinkSync(elsewhere, dir);
    await expect(store.put(Buffer.from("three"), "png")).rejects.toMatchObject({ status: 503 });
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });
});

describe("files", () => {
  it("writes a file named by an id, mode 0600, with the bytes as they came; every id is new", async () => {
    const dir = folder();
    const store = ImageStore.open({ dir, ttlMs: TTL });
    const bytes = Buffer.from([1, 2, 3, 0, 255]);
    const ids = new Set<string>();
    for (const ext of ["png", "jpg", "webp", "gif"] as const) {
      const id = await store.put(bytes, ext);
      expect(id).toMatch(IMAGE_ID);
      expect(id.endsWith(`.${ext}`)).toBe(true);
      const file = path.join(store.dir, id);
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      expect(fs.readFileSync(file).equals(bytes)).toBe(true);
      ids.add(id);
    }
    expect(ids.size).toBe(4);
  });

  it("finds a file by its id, with its type, size and the moment it expires: its mtime plus the lifetime", async () => {
    const dir = folder();
    const now = Date.now();
    const store = ImageStore.open({ dir, ttlMs: TTL, now: () => now });
    const id = await store.put(Buffer.from("abc"), "jpg");
    const mtime = fs.statSync(path.join(store.dir, id)).mtimeMs;
    expect(store.find(id)).toEqual({ id, path: path.join(store.dir, id), size: 3, type: "image/jpeg", expiresAt: mtime + TTL });
  });

  it.each([
    ["png", "image/png"],
    ["jpg", "image/jpeg"],
    ["webp", "image/webp"],
    ["gif", "image/gif"],
  ])("tells a .%s file as %s", async (ext, type) => {
    const store = ImageStore.open({ dir: folder(), ttlMs: TTL });
    const id = await store.put(Buffer.from("x"), ext as "png");
    expect(store.find(id)?.type).toBe(type);
  });

  it("finds nothing for a name that is not an id, for a file that is gone, and for a link, a folder or a file beyond its lifetime that carries an id's name", () => {
    const dir = folder();
    let now = Date.now();
    const store = ImageStore.open({ dir, ttlMs: TTL, now: () => now });
    expect(store.find("../x")).toBeNull();
    expect(store.find("notes.txt")).toBeNull();
    expect(store.find(name(1))).toBeNull();
    const outside = path.join(folder(), "secret.png");
    fs.writeFileSync(outside, "secret");
    fs.symlinkSync(outside, path.join(store.dir, name(2)));
    expect(store.find(name(2))).toBeNull();
    fs.mkdirSync(path.join(store.dir, name(3)));
    expect(store.find(name(3))).toBeNull();
    touch(store.dir, name(4), now - TTL);
    expect(store.find(name(4))).toBeNull(); // expired at its mtime plus the lifetime, swept or not
    touch(store.dir, name(5), now - TTL + 1);
    expect(store.find(name(5))).not.toBeNull();
    now += 2;
    expect(store.find(name(5))).toBeNull();
  });
});

describe("when a file expires (what a chat row tells the browser)", () => {
  it("is the file's mtime plus the lifetime, as find says it", async () => {
    const store = ImageStore.open({ dir: folder(), ttlMs: TTL });
    const id = await store.put(Buffer.from("abc"), "png");
    expect(store.expiresAt(id)).toBe(fs.statSync(path.join(store.dir, id)).mtimeMs + TTL);
    expect(store.expiresAt(id)).toBe(store.find(id)!.expiresAt);
  });

  it("is still the answer for a file past its lifetime that the sweep has not come to, which find no longer gives", () => {
    const now = Date.now();
    const store = ImageStore.open({ dir: folder(), ttlMs: TTL, now: () => now });
    touch(store.dir, name(1), now - TTL - 5000);
    expect(store.find(name(1))).toBeNull();
    expect(store.expiresAt(name(1))).toBe(now - 5000);
  });

  it("counts from the file's own date: a lifetime other than 48 hours moves it", () => {
    const store = ImageStore.open({ dir: folder(), ttlMs: HOUR_MS / 2 });
    touch(store.dir, name(1), 1_000_000);
    expect(store.expiresAt(name(1))).toBe(1_000_000 + HOUR_MS / 2);
  });

  it("is null when the file is gone, and for a name that is not an id, a link, a folder, or while images are off", () => {
    const store = ImageStore.open({ dir: folder(), ttlMs: TTL });
    expect(store.expiresAt(name(1))).toBeNull();
    expect(store.expiresAt("../x")).toBeNull();
    expect(store.expiresAt("notes.txt")).toBeNull();
    expect(store.expiresAt("")).toBeNull();
    const outside = path.join(folder(), "secret.png");
    fs.writeFileSync(outside, "secret");
    fs.symlinkSync(outside, path.join(store.dir, name(2)));
    expect(store.expiresAt(name(2))).toBeNull();
    fs.mkdirSync(path.join(store.dir, name(3)));
    expect(store.expiresAt(name(3))).toBeNull();
    const dir = folder();
    touch(dir, name(4), Date.now());
    expect(ImageStore.unavailable("a test").expiresAt(name(4))).toBeNull();
  });

  it("is null once the sweep deleted the file", () => {
    let now = Date.now();
    const store = ImageStore.open({ dir: folder(), ttlMs: TTL, now: () => now });
    touch(store.dir, name(1), now);
    expect(store.expiresAt(name(1))).not.toBeNull();
    now += TTL + 1;
    store.sweep();
    expect(store.expiresAt(name(1))).toBeNull();
  });
});

describe("the sweep", () => {
  it("deletes the files whose mtime is a lifetime old or more, and keeps the rest", () => {
    const dir = folder();
    const now = Date.now();
    const store = ImageStore.open({ dir, ttlMs: TTL, now: () => now });
    const gone = [touch(store.dir, name(1), now - TTL - 1), touch(store.dir, name(2), now - TTL), touch(store.dir, name(3, "gif"), now - 10 * TTL)];
    const kept = [touch(store.dir, name(4), now - TTL + 1000), touch(store.dir, name(5, "webp"), now), touch(store.dir, name(6, "jpg"), now + HOUR_MS)];
    expect(store.sweep()).toBe(3);
    for (const f of gone) expect(fs.existsSync(f), f).toBe(false);
    for (const f of kept) expect(fs.existsSync(f), f).toBe(true);
  });

  it("touches only names that are ids, and only files: not other files, folders or links, whatever their age", () => {
    const dir = folder();
    const now = Date.now();
    const store = ImageStore.open({ dir, ttlMs: TTL, now: () => now });
    const old = now - 10 * TTL;
    const strangers = ["notes.txt", "A.png", `${"A".repeat(21)}.png`, `${"A".repeat(23)}.png`, `${"A".repeat(22)}.heic`, `${"A".repeat(22)}.PNG`, `.${name(1)}`, `${name(1)}.tmp`].map((n) => touch(store.dir, n, old));
    const outside = path.join(folder(), "outside.png");
    fs.writeFileSync(outside, "mine");
    fs.utimesSync(outside, old / 1000, old / 1000);
    fs.symlinkSync(outside, path.join(store.dir, name(2)));
    fs.mkdirSync(path.join(store.dir, name(3)));
    expect(store.sweep()).toBe(0);
    for (const f of strangers) expect(fs.existsSync(f), f).toBe(true);
    expect(fs.readFileSync(outside, "utf8")).toBe("mine");
    expect(fs.lstatSync(path.join(store.dir, name(2))).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(store.dir, name(3))).isDirectory()).toBe(true);
  });

  it("runs when the store starts, and again every ten minutes, by the injected clock", () => {
    vi.useFakeTimers();
    const dir = folder();
    let now = Date.now();
    const store = ImageStore.open({ dir, ttlMs: TTL, now: () => now });
    const first = touch(store.dir, name(1), now - TTL - 5);
    const second = touch(store.dir, name(2), now - TTL + 5 * 60 * 1000); // expires in five minutes
    const third = touch(store.dir, name(3), now - TTL + 25 * 60 * 1000); // in twenty-five
    store.start();
    expect(fs.existsSync(first)).toBe(false); // at start
    expect(fs.existsSync(second)).toBe(true);
    expect(SWEEP_EVERY_MS).toBe(10 * 60 * 1000);
    now += SWEEP_EVERY_MS;
    vi.advanceTimersByTime(SWEEP_EVERY_MS - 1);
    expect(fs.existsSync(second)).toBe(true); // not yet
    vi.advanceTimersByTime(1);
    expect(fs.existsSync(second)).toBe(false); // ten minutes after start
    expect(fs.existsSync(third)).toBe(true);
    now += SWEEP_EVERY_MS;
    vi.advanceTimersByTime(SWEEP_EVERY_MS);
    expect(fs.existsSync(third)).toBe(true); // twenty minutes: it has five left
    now += SWEEP_EVERY_MS;
    vi.advanceTimersByTime(SWEEP_EVERY_MS);
    expect(fs.existsSync(third)).toBe(false); // thirty
    store.stop();
  });

  it("stops sweeping when stopped, and starting twice does not double it", () => {
    vi.useFakeTimers();
    const dir = folder();
    let now = Date.now();
    const store = ImageStore.open({ dir, ttlMs: TTL, now: () => now });
    store.start();
    store.start();
    expect(vi.getTimerCount()).toBe(1);
    store.stop();
    expect(vi.getTimerCount()).toBe(0);
    const late = touch(store.dir, name(1), now - 2 * TTL);
    now += SWEEP_EVERY_MS;
    vi.advanceTimersByTime(3 * SWEEP_EVERY_MS);
    expect(fs.existsSync(late)).toBe(true);
  });

  it("does not hold a process open: its timer is unref'd", () => {
    const spy = vi.spyOn(globalThis, "setInterval");
    const store = ImageStore.open({ dir: folder(), ttlMs: TTL });
    store.start();
    const timer = spy.mock.results[0]!.value as NodeJS.Timeout;
    expect(timer.hasRef()).toBe(false);
    store.stop();
    spy.mockRestore();
  });

  it("survives a folder that has gone: logs it once and sweeps nothing", () => {
    const root = folder();
    const dir = path.join(root, "images");
    const logs: string[] = [];
    const store = ImageStore.open({ dir, ttlMs: TTL, log: (l) => logs.push(l) });
    fs.rmdirSync(dir);
    expect(store.sweep()).toBe(0);
    expect(logs.at(-1)).toContain("images: the sweep cannot read");
  });
});

describe("what a file is, by its first bytes", () => {
  const bytes = (...b: Array<number | string>): Buffer => Buffer.concat(b.map((x) => (typeof x === "string" ? Buffer.from(x, "latin1") : Buffer.from([x]))));

  it.each([
    ["a PNG", bytes(0x89, "PNG", 0x0d, 0x0a, 0x1a, 0x0a, 0, 0), "image/png"],
    ["a JPEG", bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0x10, "JFIF"), "image/jpeg"],
    ["a GIF89a", bytes("GIF89a", 1, 0, 1, 0), "image/gif"],
    ["a GIF87a", bytes("GIF87a", 1, 0, 1, 0), "image/gif"],
    ["a WebP", bytes("RIFF", 0x24, 0, 0, 0, "WEBPVP8 "), "image/webp"],
    ["a HEIC", bytes(0, 0, 0, 0x18, "ftypheic", 0, 0, 0, 0), "heic"],
    ["an iPhone HEIC", bytes(0, 0, 0, 0x20, "ftypheix", 0, 0, 0, 0), "heic"],
    ["a HEIF", bytes(0, 0, 0, 0x18, "ftypmif1", 0, 0, 0, 0), "heic"],
    ["a HEIF sequence", bytes(0, 0, 0, 0x18, "ftypmsf1", 0, 0, 0, 0), "heic"],
  ])("%s", (_what, data, type) => {
    expect(sniff(data)).toBe(type);
  });

  it.each([
    ["nothing", bytes()],
    ["a PNG that stops short", bytes(0x89, "PNG", 0x0d, 0x0a, 0x1a)],
    ["a JPEG that stops short", bytes(0xff, 0xd8)],
    ["text", bytes("<html><script>alert(1)</script>")],
    ["an SVG", bytes('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ["a RIFF that is a WAV", bytes("RIFF", 0, 0, 0, 0, "WAVEfmt ")],
    ["an AVIF", bytes(0, 0, 0, 0x18, "ftypavif", 0, 0, 0, 0)],
    ["a BMP", bytes("BM", 0, 0, 0, 0, 0, 0)],
    ["a GIF with a wrong version", bytes("GIF90a", 1, 0)],
  ])("%s is nothing we take", (_what, data) => {
    expect(sniff(data)).toBeNull();
  });
});
