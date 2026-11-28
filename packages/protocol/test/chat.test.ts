import { describe, expect, it } from "vitest";
import {
  CHAT_OPERATION_NAMES,
  CHAT_PREFIX,
  ChatAnswerInputSchema,
  ChatAnswerResultSchema,
  ChatEffortInputSchema,
  ChatModelInputSchema,
  ChatOlderInputSchema,
  ChatResultInputSchema,
  ChatSendInputSchema,
  ChatStopInputSchema,
  MAX_MESSAGE_CHARS,
  MAX_MESSAGE_IMAGES,
  MAX_PAGE,
  chatPath,
  inlineImagePath,
} from "../src/index.js";

describe("the path of an image inside a message (DEV-47)", () => {
  it("is under the chat prefix, with the row id made safe for a path", () => {
    expect(inlineImagePath("t7", "u1", 0)).toBe(`${CHAT_PREFIX}t7/rows/u1/images/0`);
    expect(inlineImagePath("t7", "a/b c?#", 3)).toBe(`${CHAT_PREFIX}t7/rows/a%2Fb%20c%3F%23/images/3`);
  });
});

describe("chat operation inputs", () => {
  it("names seven operations under one prefix", () => {
    expect(CHAT_OPERATION_NAMES).toEqual(["send", "stop", "model", "effort", "older", "result", "answer"]);
    expect(chatPath("older")).toBe(`${CHAT_PREFIX}older`);
  });

  it("accepts a well-formed input of each", () => {
    expect(ChatSendInputSchema.safeParse({ terminal: "t7", text: "hello" }).success).toBe(true);
    expect(ChatStopInputSchema.safeParse({ terminal: "t7" }).success).toBe(true);
    expect(ChatModelInputSchema.safeParse({ terminal: "t7", model: "p/m" }).success).toBe(true);
    expect(ChatEffortInputSchema.safeParse({ terminal: "t7", effort: "high" }).success).toBe(true);
    expect(ChatOlderInputSchema.safeParse({ terminal: "t7", before: "row.1" }).success).toBe(true);
    expect(ChatOlderInputSchema.safeParse({ terminal: "t7", before: "row.1", limit: MAX_PAGE }).success).toBe(true);
    expect(ChatResultInputSchema.safeParse({ terminal: "t7", row: "row.1" }).success).toBe(true);
    expect(ChatAnswerInputSchema.safeParse({ terminal: "t7", id: "call_1", answer: { kind: "selection", selections: ["Blue"] } }).success).toBe(true);
  });

  it.each([
    ["a terminal on another machine", ChatSendInputSchema, { terminal: "cachyos/t7", text: "x" }],
    ["a terminal that is a name", ChatSendInputSchema, { terminal: "pi-one", text: "x" }],
    ["an empty message", ChatSendInputSchema, { terminal: "t7", text: "" }],
    ["a message past the limit", ChatSendInputSchema, { terminal: "t7", text: "x".repeat(MAX_MESSAGE_CHARS + 1) }],
    ["a message that is not text", ChatSendInputSchema, { terminal: "t7", text: 7 }],
    ["an extra field", ChatStopInputSchema, { terminal: "t7", force: true }],
    ["no model", ChatModelInputSchema, { terminal: "t7" }],
    ["an empty effort", ChatEffortInputSchema, { terminal: "t7", effort: "" }],
    ["a page limit of zero", ChatOlderInputSchema, { terminal: "t7", before: "r", limit: 0 }],
    ["a page limit past the maximum", ChatOlderInputSchema, { terminal: "t7", before: "r", limit: MAX_PAGE + 1 }],
    ["a fractional page limit", ChatOlderInputSchema, { terminal: "t7", before: "r", limit: 1.5 }],
    ["no row", ChatResultInputSchema, { terminal: "t7" }],
    ["an answer with no id", ChatAnswerInputSchema, { terminal: "t7", answer: {} }],
    ["an answer with an empty id", ChatAnswerInputSchema, { terminal: "t7", id: "", answer: {} }],
    ["an answer that is a list", ChatAnswerInputSchema, { terminal: "t7", id: "c", answer: [] }],
    ["an answer that is text", ChatAnswerInputSchema, { terminal: "t7", id: "c", answer: "Blue" }],
    ["an answer on another machine", ChatAnswerInputSchema, { terminal: "cachyos/t7", id: "c", answer: {} }],
    ["an answer with an extra field", ChatAnswerInputSchema, { terminal: "t7", id: "c", answer: {}, force: true }],
  ])("refuses %s", (_name, schema, input) => {
    expect(schema.safeParse(input).success).toBe(false);
  });
});

describe("the answer result", () => {
  it.each([{ status: "delivered" }, { status: "invalid", reason: 'option "Purple" not offered' }, { status: "closed" }, { status: "not_found" }])("accepts %j", (result) => {
    expect(ChatAnswerResultSchema.safeParse(result).success).toBe(true);
  });

  it.each([{ status: "invalid" }, { status: "maybe" }, {}])("refuses %j", (result) => {
    expect(ChatAnswerResultSchema.safeParse(result).success).toBe(false);
  });
});

describe("send with images (DEV-45)", () => {
  const id = (c: string, ext = "png") => `${c.repeat(22)}.${ext}`;
  const send = (images: unknown) => ChatSendInputSchema.safeParse({ terminal: "t7", text: "[Image #1]", images });

  it("takes no images, an empty list, and up to 5 with numbers from 1 to 99, each once", () => {
    expect(MAX_MESSAGE_IMAGES).toBe(5);
    expect(ChatSendInputSchema.safeParse({ terminal: "t7", text: "hello" }).success).toBe(true);
    expect(send([]).success).toBe(true);
    expect(send([{ n: 1, id: id("A") }]).success).toBe(true);
    expect(send([{ n: 99, id: id("A", "webp") }, { n: 7, id: id("B", "jpg") }, { n: 2, id: id("C", "gif") }, { n: 3, id: id("D") }, { n: 4, id: id("E") }]).success).toBe(true);
  });

  it("takes one file under two numbers", () => {
    expect(send([{ n: 1, id: id("A") }, { n: 2, id: id("A") }]).success).toBe(true);
  });

  it.each([
    ["6 images", [1, 2, 3, 4, 5, 6].map((n) => ({ n, id: id("A") }))],
    ["a number used twice", [{ n: 1, id: id("A") }, { n: 1, id: id("B") }]],
    ["number 0", [{ n: 0, id: id("A") }]],
    ["number 100", [{ n: 100, id: id("A") }]],
    ["a fractional number", [{ n: 1.5, id: id("A") }]],
    ["a number that is text", [{ n: "1", id: id("A") }]],
    ["no number", [{ id: id("A") }]],
    ["no id", [{ n: 1 }]],
    ["an id that is a path", [{ n: 1, id: `/tmp/herdr-web-images-501/${id("A")}` }]],
    ["an id with a ..", [{ n: 1, id: `../${id("A")}` }]],
    ["an id of 21 characters", [{ n: 1, id: `${"A".repeat(21)}.png` }]],
    ["an id with another extension", [{ n: 1, id: id("A", "heic") }]],
    ["an id with a line after it", [{ n: 1, id: `${id("A")}\n` }]],
    ["an extra field on an image", [{ n: 1, id: id("A"), path: "/etc/passwd" }]],
    ["images that are not a list", { n: 1, id: id("A") }],
    ["images that are null", null],
  ])("refuses %s", (_name, images) => {
    expect(send(images).success).toBe(false);
  });
});
