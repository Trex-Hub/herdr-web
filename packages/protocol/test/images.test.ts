// DEV-45: the image constants, and PROTOCOL.md's "Images" held to them.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HEIC_TYPES, IMAGE_HEIC_MESSAGE, ImageUploadedSchema, IMAGE_ID, IMAGE_TYPE_MESSAGE, IMAGE_TYPES, IMAGES_PATH, MAX_IMAGE_BYTES, imagePath, isImageType } from "../src/index.js";

const doc = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../PROTOCOL.md"), "utf8");
const section = doc.slice(doc.indexOf("## Images (plain HTTP)"), doc.indexOf("## Main socket"));

describe("image ids", () => {
  const body = "A".repeat(22);
  it.each(["png", "jpg", "webp", "gif"])("take 22 base64url characters and .%s", (ext) => {
    expect(IMAGE_ID.test(`${body}.${ext}`)).toBe(true);
    expect(IMAGE_ID.test(`ab_-CD0123456789abcdef.${ext}`)).toBe(true);
  });

  it.each([
    "",
    body,
    `${body}.jpeg`,
    `${body}.heic`,
    `${body}.PNG`,
    `${body}.png.png`,
    `${body}.png\n`,
    `${"A".repeat(21)}.png`,
    `${"A".repeat(23)}.png`,
    `../${body}.png`,
    `${"A".repeat(11)}/${"A".repeat(10)}.png`,
    `${"A".repeat(21)}=.png`,
    `${"A".repeat(21)}+.png`,
    `${"A".repeat(21)}\0.png`,
    ` ${body}.png`,
  ])("refuse %j", (id) => {
    expect(IMAGE_ID.test(id)).toBe(false);
  });

  it("make a path under /api/images", () => {
    expect(imagePath(`${body}.png`)).toBe(`/api/images/${body}.png`);
    expect(IMAGES_PATH).toBe("/api/images");
  });
});

describe("what an image may be", () => {
  it("is PNG, JPEG, WebP or GIF, each with its extension", () => {
    expect(IMAGE_TYPES).toEqual({ "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" });
    expect(["image/png", "image/jpeg", "image/webp", "image/gif"].every(isImageType)).toBe(true);
    for (const t of ["image/heic", "image/svg+xml", "toString", "constructor", "__proto__", "IMAGE/PNG", ""]) expect(isImageType(t), t).toBe(false);
  });

  it("is at most 20 MB, as 20 × 1024 × 1024 bytes", () => {
    expect(MAX_IMAGE_BYTES).toBe(20_971_520);
  });

  it("names HEIC and HEIF as the ones to turn away with a sentence of their own", () => {
    expect(HEIC_TYPES).toEqual(["image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence"]);
    expect(IMAGE_HEIC_MESSAGE).toBe("HEIC images can't be sent. Export it as JPEG or PNG.");
    expect(IMAGE_TYPE_MESSAGE).toBe("Only PNG, JPEG, WebP and GIF images can be sent.");
  });
});

describe("PROTOCOL.md, Images", () => {
  it("has its section, and says what the code says", () => {
    expect(section.length).toBeGreaterThan(500);
    expect(section).toContain("`POST /api/images`");
    expect(section).toContain("`GET /api/images/<id>`");
    expect(section).toContain(IMAGE_HEIC_MESSAGE);
    expect(section).toContain(IMAGE_TYPE_MESSAGE);
    expect(section).toContain("This image is over 20 MB.");
    expect(section).toContain("This image has expired.");
    expect(section).toContain("`^[A-Za-z0-9_-]{22}\\.(png|jpg|webp|gif)$`");
    for (const t of Object.keys(IMAGE_TYPES)) expect(section).toContain(`\`${t}\``);
    for (const t of HEIC_TYPES.slice(0, 2)) expect(section).toContain(`\`${t}\``);
  });

  it("quotes the id pattern the code uses", () => {
    const quoted = /`(\^\[A-Za-z0-9_-\]\{22\}\\\.\(png\|jpg\|webp\|gif\)\$)`/.exec(section)![1]!;
    expect(new RegExp(quoted).source).toBe(IMAGE_ID.source);
  });
});

describe("what an upload answers with", () => {
  it("is {id} with an image id, and nothing else is taken", () => {
    const id = `${"A".repeat(22)}.png`;
    expect(ImageUploadedSchema.parse({ id })).toEqual({ id });
    expect(ImageUploadedSchema.safeParse({ id: "../x.png" }).success).toBe(false);
    expect(ImageUploadedSchema.safeParse({}).success).toBe(false);
  });
});
