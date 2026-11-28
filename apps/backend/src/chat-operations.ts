import { ActionError, PI_BUILTIN_COMMANDS, PI_LIVE_MAX_SEND_BYTES, type SendBlock, type Thread } from "@herdr-web/agents";
import type { CoreSession } from "@herdr-web/core-client";
import type {
  ChatAnswerInput,
  ChatAnswerResult,
  ChatDone,
  ChatImage,
  ChatEffortInput,
  ChatModelInput,
  ChatOlderInput,
  ChatPage,
  ChatResultInput,
  ChatSendInput,
  ChatSent,
  ChatStopInput,
  ChatToolResult,
  ImageType,
} from "@herdr-web/protocol";
import type { ChatHub } from "./chat.js";
import { imagesOffMessage, sniff, type ImageStore } from "./images.js";
import { base64Length, imagesOf, renumber } from "./inline-images.js";
import { coreFailure, OperationFailure } from "./operations.js";

/**
 * What the browser may do to a chat: send, stop, change model or effort, ask for an older page or
 * a whole tool result, answer an open prompt. Each checks that the terminal is live, on this computer and has a chat
 * before anything is asked of the agent; a refusal is a sentence. The one write to core is typing
 * one of pi's own `/commands` into the terminal.
 */
export class ChatOperations {
  constructor(
    private readonly session: CoreSession,
    private readonly chat: ChatHub,
    private readonly images: ImageStore,
  ) {}

  /** The thread of a terminal, or the refusal. */
  private thread(terminal: string): Thread {
    const t = this.session.store.get(terminal);
    if (!t) throw new OperationFailure(404, `No terminal ${terminal}.`);
    if (t.state !== "live") throw new OperationFailure(409, `${terminal} has ended.`);
    const thread = this.chat.thread(terminal);
    if (!thread || thread.closed) throw new OperationFailure(409, this.chat.whyNot(terminal));
    return thread;
  }

  /** An agent action's failure is its own sentence; anything else is ours to hide. */
  private async act<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ActionError) throw new OperationFailure(409, error.message);
      if (error instanceof OperationFailure) throw error;
      throw new OperationFailure(500, "Something went wrong in the bridge.");
    }
  }

  async send(input: ChatSendInput): Promise<ChatSent> {
    const thread = this.thread(input.terminal);
    const command = input.text.startsWith("/") ? /^\/(\S*)\s*([\s\S]*)$/.exec(input.text) : null;
    const name = command?.[1] ?? "";
    const rest = (command?.[2] ?? "").trim();
    const images = input.images ?? [];
    // pi's own commands are run by pi (or typed into its terminal) and take no image: the marker would reach nothing that reads it.
    if (images.length > 0 && command !== null && (name === "compact" || PI_BUILTIN_COMMANDS.includes(name))) {
      throw new OperationFailure(400, `Images can't go with /${name}.`);
    }
    if (name === "compact") {
      await this.act(() => thread.compact(rest === "" ? undefined : rest));
      return { via: "agent" };
    }
    if (name === "name" && rest !== "") {
      await this.act(() => thread.setName(rest));
      return { via: "agent" };
    }
    if (command === null || !PI_BUILTIN_COMMANDS.includes(name)) {
      // A message, or a command that is not one of pi's own (a skill, a prompt template, an extension's): pi runs it as it runs anything sent.
      const text = this.withPaths(input.text, images);
      const blocks = images.length > 0 && thread.canSendImages() ? await this.inlineBlocks(input.terminal, input.text, images) : undefined;
      await this.act(() => thread.send(text, blocks));
      return { via: "agent" };
    }
    // One of pi's own screens (`/model`, `/tree`, ...): typed into the terminal as a person would, after the input box is emptied so
    // it is not appended to a draft.
    await this.act(() => thread.clearInput());
    try {
      await this.session.call("terminal.send", { terminal: input.terminal, text: input.text });
    } catch (error) {
      throw coreFailure(error);
    }
    return { via: "terminal" };
  }

  /**
   * The text the agent gets: each `[Image #n]` of an attached image written as `[Image #n: <path of its file>]`, so the agent can read
   * the file. Every image's marker must be in the text and its file must still be there; the first one that is not is the refusal.
   */
  private withPaths(text: string, images: ChatImage[]): string {
    if (images.length === 0) return text;
    if (this.images.offReason !== null) throw new OperationFailure(503, imagesOffMessage(this.images.offReason));
    const paths = new Map<number, string>();
    for (const { n, id } of images) {
      if (!text.includes(`[Image #${n}]`)) throw new OperationFailure(400, `Image #${n} is not in the message.`);
      const file = this.images.find(id);
      if (file === null) throw new OperationFailure(409, `Image #${n} has expired. Remove it and attach it again.`);
      paths.set(n, file.path);
    }
    // One pass, so a path is never read for markers again.
    return text.replace(/\[Image #([1-9]\d?)\]/g, (marker, n: string) => (paths.has(Number(n)) ? `[Image #${n}: ${paths.get(Number(n))}]` : marker));
  }

  /**
   * The message as the agent can take it with its images in it: the renumbered text, then the images in that order as base64. Undefined
   * when it should go by paths instead: a marker in the text has no image attached (the labels could lie), or the images alone would
   * not fit in a line to the agent (then nothing is read for nothing, and one line says so). `withPaths` has checked the markers and
   * the files already; a file that goes in between still refuses with the same sentence.
   */
  private async inlineBlocks(terminal: string, text: string, images: ChatImage[]): Promise<SendBlock[] | undefined> {
    const numbered = renumber(text, images);
    if (numbered === null) return undefined;
    const expired = ({ n }: ChatImage) => new OperationFailure(409, `Image #${n} has expired. Remove it and attach it again.`);
    let size = 0;
    for (const image of numbered.order) {
      const file = this.images.find(image.id);
      if (file === null) throw expired(image);
      size += base64Length(file.size);
    }
    if (size > PI_LIVE_MAX_SEND_BYTES) {
      this.chat.log(`chat: terminal ${JSON.stringify(terminal)}: a message with ${imagesOf(numbered.order.length)} is over the ${PI_LIVE_MAX_SEND_BYTES.toLocaleString("en-US")} bytes pi-live takes in a line (the images alone come to ${size.toLocaleString("en-US")}); sent with file paths`);
      return undefined;
    }
    const blocks: SendBlock[] = [{ type: "text", text: numbered.text }];
    for (const image of numbered.order) {
      const file = await this.images.read(image.id);
      if (file === null) throw expired(image);
      blocks.push({ type: "image", data: file.bytes.toString("base64"), mimeType: file.type });
    }
    return blocks;
  }

  async stop(input: ChatStopInput): Promise<ChatDone> {
    const thread = this.thread(input.terminal);
    await this.act(() => thread.stop());
    return { ok: true };
  }

  async model(input: ChatModelInput): Promise<ChatDone> {
    const thread = this.thread(input.terminal);
    await this.act(() => thread.setModel(input.model));
    return { ok: true };
  }

  async effort(input: ChatEffortInput): Promise<ChatDone> {
    const thread = this.thread(input.terminal);
    await this.act(() => thread.setEffort(input.effort));
    return { ok: true };
  }

  async older(input: ChatOlderInput): Promise<ChatPage> {
    const thread = this.thread(input.terminal);
    return this.act(() => thread.page(input.before, input.limit));
  }

  async result(input: ChatResultInput): Promise<ChatToolResult> {
    const thread = this.thread(input.terminal);
    return { text: await this.act(() => thread.toolResult(input.row)) };
  }

  /**
   * One image of a user message that went to pi with its images inside (`inlineImages` of its row), for the GET that serves it: the
   * bytes of the session file and the type they are by their first bytes, never the type the session file says. Null for anything
   * that is not there: no thread, no such row, no such image, or bytes that are not one of the four types.
   */
  inlineImage(terminal: string, row: string, index: number): { bytes: Buffer; type: ImageType } | null {
    let thread: Thread;
    try {
      thread = this.thread(terminal);
    } catch {
      return null;
    }
    const data = thread.inlineImage(row, index);
    if (data === null) return null;
    const bytes = Buffer.from(data, "base64");
    const type = sniff(bytes);
    return type === null || type === "heic" ? null : { bytes, type };
  }

  /** An answer to an open prompt. Not checked here: pi-ask-user decides, and an invalid one says why. */
  async answer(input: ChatAnswerInput): Promise<ChatAnswerResult> {
    const thread = this.thread(input.terminal);
    return this.act(() => thread.answer(input.id, input.answer));
  }
}
