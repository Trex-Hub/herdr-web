import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { IMAGE_ID, IMAGE_TYPES, type ImageExtension, type ImageType } from "@herdr-web/protocol";
import { OperationFailure } from "./operations.js";

/** How often the folder is swept for images past their lifetime. */
export const SWEEP_EVERY_MS = 10 * 60 * 1000;

export const HOUR_MS = 60 * 60 * 1000;

/** The sentence for every request while images are off. `reason` has no full stop of its own. */
export const imagesOffMessage = (reason: string): string => `Images are off: ${reason}.`;

export interface ImageStoreOptions {
  /** The folder. It is made (mode 0700) when it is not there. */
  dir: string;
  /** How long a file is kept, counted from when it was written. */
  ttlMs: number;
  now?: () => number;
  log?: (line: string) => void;
  /** Who must own the folder; the bridge's own user unless a test says another. */
  uid?: number;
}

export interface StoredImage {
  id: string;
  /** Absolute, inside the folder. */
  path: string;
  size: number;
  type: ImageType;
  /** When the sweep may delete it: the file's mtime plus the lifetime, in ms since epoch. */
  expiresAt: number;
}

const TYPE_OF_EXTENSION: Record<ImageExtension, ImageType> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

/**
 * The folder uploaded images live in, and nothing else: the folder is the only record, no list is kept in memory.
 * A file is named by its id (16 random bytes, base64url, and its extension), written with mode 0600, and deleted by the sweep once
 * its mtime is older than the lifetime. The folder is checked when the store opens and again before each write; a folder that fails a
 * check turns images off (`offReason`), and `find` and `put` then refuse.
 */
export class ImageStore {
  private timer: NodeJS.Timeout | null = null;

  private constructor(
    /** The folder with its symlinks resolved, which is how pi names a file in it. */
    readonly dir: string,
    readonly ttlMs: number,
    private readonly reason: string | null,
    private readonly now: () => number,
    private readonly log: (line: string) => void,
    private readonly uid: number | undefined,
  ) {}

  /** Check the folder (making it when it is missing). Never throws: a folder that fails a check gives a store that is off. */
  static open(opts: ImageStoreOptions): ImageStore {
    const log = opts.log ?? (() => {});
    const uid = opts.uid ?? process.getuid?.();
    const reason = checkFolder(opts.dir, uid);
    if (reason !== null) return ImageStore.unavailable(reason, log);
    const dir = fs.realpathSync(opts.dir);
    log(`images: keeping uploads for ${opts.ttlMs / HOUR_MS} hours in ${dir}`);
    return new ImageStore(dir, opts.ttlMs, null, opts.now ?? Date.now, log, uid);
  }

  /** A store with images off, for `reason` (a clause with no full stop). Logs one line. */
  static unavailable(reason: string, log: (line: string) => void = () => {}): ImageStore {
    log(`images: off, ${reason}`);
    return new ImageStore("", 0, reason, Date.now, log, undefined);
  }

  /** Why images are off, or null when they are on. */
  get offReason(): string | null {
    return this.reason;
  }

  /** Sweep now and every ten minutes. Does nothing while images are off. */
  start(): void {
    if (this.reason !== null || this.timer !== null) return;
    this.sweep();
    this.timer = setInterval(() => this.sweep(), SWEEP_EVERY_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** Delete the files past their lifetime, and only files named like an id. Returns how many went. */
  sweep(): number {
    if (this.reason !== null) return 0;
    let names: string[];
    try {
      names = fs.readdirSync(this.dir);
    } catch (err) {
      this.log(`images: the sweep cannot read ${this.dir}: ${(err as Error).message}`);
      return 0;
    }
    const now = this.now();
    let removed = 0;
    for (const name of names) {
      if (!IMAGE_ID.test(name)) continue;
      const file = path.join(this.dir, name);
      try {
        const st = fs.lstatSync(file);
        if (!st.isFile() || st.mtimeMs + this.ttlMs > now) continue;
        fs.unlinkSync(file);
        removed++;
      } catch {
        // gone already
      }
    }
    return removed;
  }

  /** Write the file and return its id. Throws an OperationFailure (503) when the folder no longer passes its checks. */
  async put(bytes: Buffer, extension: ImageExtension): Promise<string> {
    const reason = this.reason ?? checkFolder(this.dir, this.uid);
    if (reason !== null) throw new OperationFailure(503, imagesOffMessage(reason));
    const id = `${randomBytes(16).toString("base64url")}.${extension}`;
    try {
      await fs.promises.writeFile(path.join(this.dir, id), bytes, { flag: "wx", mode: 0o600 });
    } catch (err) {
      this.log(`images: cannot write ${id}: ${(err as Error).message}`);
      throw err;
    }
    return id;
  }

  /** The file for an id: null for a name that is not an id, a file that is gone, and one past its lifetime (the sweep has not come yet). */
  find(id: string): StoredImage | null {
    const stat = this.stat(id);
    if (stat === null || stat.expiresAt <= this.now()) return null;
    return { id, path: path.join(this.dir, id), size: stat.size, type: TYPE_OF_EXTENSION[id.slice(id.lastIndexOf(".") + 1) as ImageExtension], expiresAt: stat.expiresAt };
  }

  /**
   * The bytes of the file `find` gives, with its type. Null when `find` gives none, and when the file goes between the two (the sweep
   * can come then): in both the image has expired.
   */
  async read(id: string): Promise<{ bytes: Buffer; type: ImageType } | null> {
    const file = this.find(id);
    if (file === null) return null;
    try {
      return { bytes: await fs.promises.readFile(file.path), type: file.type };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  /**
   * When the file for an id is deleted: its mtime plus the lifetime, in ms since epoch. Still the answer for a file past its lifetime that
   * the sweep has not come to; null when there is no such file (or images are off). This is what a chat row tells the browser.
   */
  expiresAt(id: string): number | null {
    return this.stat(id)?.expiresAt ?? null;
  }

  private stat(id: string): { size: number; expiresAt: number } | null {
    if (this.reason !== null || !IMAGE_ID.test(id)) return null;
    let st: fs.Stats;
    try {
      st = fs.lstatSync(path.join(this.dir, id));
    } catch {
      return null;
    }
    return st.isFile() ? { size: st.size, expiresAt: st.mtimeMs + this.ttlMs } : null;
  }
}

/** Null when `dir` is a real folder of the right user that nobody else can enter; otherwise why not. Makes the folder when it is missing. */
function checkFolder(dir: string, uid: number | undefined): string | null {
  let st = lstat(dir);
  if (st === "missing") {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    } catch (err) {
      return `the folder ${dir} cannot be made (${(err as NodeJS.ErrnoException).code ?? "error"})`;
    }
    st = lstat(dir);
  }
  if (st === "missing") return `the folder ${dir} is not there`;
  if (st instanceof Error) return `the folder ${dir} cannot be read (${(st as NodeJS.ErrnoException).code ?? "error"})`;
  if (st.isSymbolicLink()) return `${dir} is a symbolic link, not a folder`;
  if (!st.isDirectory()) return `${dir} is not a folder`;
  if (uid !== undefined && st.uid !== uid) return `${dir} belongs to another user`;
  if ((st.mode & 0o077) !== 0) return `${dir} can be entered by other users (mode ${(st.mode & 0o777).toString(8)}, it must be 700)`;
  return null;
}

function lstat(p: string): fs.Stats | "missing" | Error {
  try {
    return fs.lstatSync(p);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : (err as Error);
  }
}

// --- what a file is -----------------------------------------------------------------------------

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** The `ftyp` brands of HEIC and HEIF files: what an iPhone's camera writes, and its relatives. */
const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1"]);

/** What the first bytes say the file is: one of the four types, `"heic"`, or null for anything else. */
export function sniff(bytes: Buffer): ImageType | "heic" | null {
  const ascii = (from: number, to: number): string => bytes.toString("latin1", from, to);
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG)) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 6 && (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a")) return "image/gif";
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (bytes.length >= 12 && ascii(4, 8) === "ftyp" && HEIC_BRANDS.has(ascii(8, 12))) return "heic";
  return null;
}

export const extensionOf = (type: ImageType): ImageExtension => IMAGE_TYPES[type];
