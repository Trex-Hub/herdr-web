# Chat

![A pi agent's chat in herdr-web: a table, tool calls folded into one line, and markdown](images/chat.png)

A pi agent with [pi-live](https://github.com/Trex-Hub/pi-live) loaded gets a chat view in its pane, next to the terminal. pi-ask-user bundles pi-live, so a pi with [pi-ask-user](https://github.com/Trex-Hub/pi-ask-user) has it too.

## Set up

1. Install pi-live 0.2 or later (0.3 or later to send images inside the message, see [Images](#images)): `pi install git:github.com/Trex-Hub/pi-live`. If you use pi-ask-user, update it instead (`pi update`), because it already includes pi-live. Questions in the chat need the Trex-Hub fork of pi-ask-user (a plain pi-ask-user asks in the terminal only). To try it for one run without installing, start pi with `pi -e git:github.com/Trex-Hub/pi-live`.
2. Restart any pi that is already running. Extensions load at start-up.
3. Run pi interactively, in a terminal of the core the backend is connected to.

`/new`, `/resume`, `/fork` and `/reload` keep the chat, which follows pi into the new session.

A pi is linked to its terminal only if all of these hold:

- pi-live names the terminal. It reads `HC_TERMINAL_ID`, which core sets in every terminal.
- pi is interactive. `pi -p`, JSON and RPC runs, such as a sub-agent started from inside a pi, are never linked.
- The terminal is live, on this computer, in the backend's core.
- pi-live and the backend use the same folder ([configuration](configuration.md#which-pi-live-folder)).

### Control

The backend connects as a chat client named `herdr-web`. With control off, the chat still shows but nothing can be sent. To turn it off for a pi, set `PI_LIVE_CONTROL=0`, or put `{ "control": false }` in `pi-live.json`.

Your own pis accept control from any program running as you, so treat pi-live's folder as private.

## In the pane

A terminal with a chat shows a **Chat / Terminal** toggle. Chat is the default, and the browser remembers your choice per terminal. Only the shown side is live: the chat subscribes while Chat is shown, and the terminal attaches while Terminal is shown.

When a pane has no chat, or can't send, it shows one line saying why:

| Line | Meaning |
| --- | --- |
| "Chat needs pi-live 0.2 or later…" | The terminal runs pi but has no chat. It shows above the terminal, and you can dismiss it. |
| "Update pi-live to chat with this pi." | That pi-live cannot chat. The rows show, and the composer is off. |
| "Control is off for this pi." | The rows show, and the composer is off. |
| "pi-live is not connected to this agent, so nothing can be sent" | pi went away. The last rows stay, dimmed, until it comes back. |

## The thread

- **Your messages** are bubbles on the right. The agent's replies are markdown, with highlighted code blocks you can copy.
- **Thinking** shows as "Thought" and opens to its text.
- **Tool calls** take one line each: name, main argument, duration and outcome. A line opens to the call and its result.
- **Runs of tool calls and thinking** collapse into one line, such as "Thought, ran 5 commands, read 1 file". The run the agent is working on stays open until the turn ends.
- **Compactions** and **model switches** show as dividers. Notices are quiet lines.
- **Messages from other agents** over [pi-link](#pi-link) are bubbles on the left. See below.
- **Under each reply** are a copy button and the model and effort it was written with.
- **Scrolling.** The thread follows new text until you scroll up. **Jump to latest** brings it back. Older history loads as you near the top.

## pi-link

When the agent talks to other pi terminals over [pi-link](https://github.com/alvivar/pi-link), the thread reads like a conversation between them.

- **Messages it received** are bubbles on the left, each under the sender's name, a small avatar with its initials, "pi-link" and the time. Several messages from one sender in a row share the name. A long message shows its first lines and **Show more**. Messages are markdown.
- **Messages it sent** (`link_send`) are dashed bubbles on the right, under "To <name>", with "Sending", "Sent · <time>", "Stopped", or "Not delivered: <reason>" in red when pi-link could not deliver it.
- **Each terminal has its own colour**, the same in every chat: it comes from the terminal's name.
- **`link_list`** is one line, "Listed 3 terminals", which opens to each terminal and its status. **`link_compact`** is a small line, "Asked <name> to compact", and the answer is another, "<name> compacted" or what went wrong.
- These are never folded into a run of tool calls.
- A batch the app cannot split into its messages for certain (a message that quotes another one's `From "…":` header) shows as one bubble with all of its text and a note saying so.

The app only shows what pi-link wrote in the session; sending to another terminal from the browser is not part of it. Messages that other extensions show in the chat stay quiet lines.

## The agent's todo list

When the agent keeps a todo list (the `todo` tool of [rpiv-todo](https://github.com/juicesharp/rpiv-mono/tree/main/packages/rpiv-todo)), the chat shows it as a card pinned on top of the composer, as the terminal shows it above its editor.

- The header reads **Todos** and `done/total`. Click it to collapse the card to one line with the task being worked on and a thin progress meter; click again to open it. It starts open.
- A task waiting is a dashed circle; the one in progress is a turning ring, in bold, with what the agent is doing under it; a finished one is a green check, struck through. A task that waits on another one that is not done says `after #5`. A screen reader hears each row's state first ("In progress: …"), and a polite message names the task being worked on, at most every three seconds.
- A list of more than five tasks folds to what matters: finished tasks become `✓ 3 done`, then the task in progress and the next two, then `+4 more`. Click either to see every row, and **Show less** to fold again. The whole card, header included, never takes more than a third of the window height; the rows scroll inside. While a question from the agent is open the card folds to its header so the question has the room, and opens again when it is answered.
- Deleted tasks are not shown, and an empty list shows no card. When every task is done the card stays as `Todos 4/4` until you send the next message, then it goes. When the turn ends, the ring of a task still in progress stops turning (it does not turn at all for someone who asked their system for reduced motion).
- The list updates as the agent works. It is always the agent's latest list in full, never added to.
- In the thread the `todo` calls are short lines in the run of steps (`Started: Fix the parser`, `Completed: …`, `Added 5 tasks`), not JSON. A call that failed, or an action the app does not know, shows as any tool does.

The list is only shown; changing it from the browser is not part of this.

## Questions from the agent

When pi asks you something with [pi-ask-user](https://github.com/Trex-Hub/pi-ask-user) (its `ask_user` tool, the Trex-Hub fork that parks each prompt on pi-live), the composer gives way to a panel, and the thread shows the question as one line.

- **The panel** takes the composer's place until the question is answered or closed. With several waiting, the oldest shows first and "1 more question waiting" says so. **Stop** stays in the panel.
- **Choices** are one list, each with its number. Pressing a number picks that row. A single choice without a comment is sent as soon as you pick; with several choices you tick rows and press **Submit**.
- **Type something else…** is the last row when the question allows free text. Typing there replaces any pick, and Enter sends it.
- **A comment** is an optional line under the choices when the question allows one.
- **Several questions at once** show one at a time, with **n/N** at the right, **Previous**, **Skip** and **Next**. Picking an answer moves on to the next question, and the last one waits for **Submit**. One answer goes to pi at the end, with the skipped questions marked.
- **A long context** shows its first lines, with **Show more**.
- If pi refuses an answer, its reason shows under the choices and the panel stays. If the question was already answered or closed (at the keyboard, in another window), the panel says so and goes.

The line in the thread follows the question: "Awaiting input…" while it is open (with "· expires in 2 min" when it has a deadline), "Answered" for the moment between sending and pi's reply, then **"Asked: … · Answered: …"**, which opens to every question and answer. A batch reads **"Asked: <heading> · 2 of 3 answered"** (the heading is the call's top-level `question`; without one, "3 questions"), or "0 of 3 answered" when every question was skipped. A question that was cancelled, timed out or cut off by Stop reads "Not answered"; one that pi went away in the middle of reads "Stopped".

A prompt that pi-live does not hold (a pi with no pi-ask-user, or an old one) shows a read-only card with the question, its options and "Answer in the terminal." You answer it in the terminal; the line still ends with the answer.

## Approving guardrails prompts

With [pi-guardrails](https://github.com/Trex-Hub/pi-guardrails) (the Trex-Hub fork that parks each prompt on pi-live), a dangerous command or a path outside the workspace can be approved from the chat. A delegate (a classifier that decides for you) still goes first; the card shows only what reaches you.

- **The card** takes the composer's place: "Needs approval" and the tool, the question ("Run this command?", "Use a file outside the workspace?", "Open a folder outside the workspace?"), "Guardrails stopped it: <reason>", then the command whole (numbered when it has several lines, folded past 12 lines with **Show all N lines**, or past about 1,400 characters with **Show the whole command**) or the path. With several waiting, the oldest shows with "1 of N" and "N more waiting".
- **Allow once** is the main button. The arrow beside it opens the wider grants: **Allow for session** for a command; for a path the folder once, the file or folder for the session, and **Always allow** (saved to the project's or your global guardrails settings, as the line under it says; off with its reason in a project that is not trusted). **Deny** is next to it, and for a command **Deny and stop the turn** denies and stops the agent.
- **Safety**: Allow (and Deny and stop the turn) stays off for 0.6 s after a card appears (a thin bar fills meanwhile), so a tap meant for something else cannot approve or abort. Enter never approves (on the arrow it opens the menu). **Esc** denies, **⌘/Ctrl+Enter** allows once; Deny works at once. The command is never cut: long lines and runs of spaces wrap inside the box, so nothing can be pushed out of sight. The card is announced as a dialog, and shows "Sending…" while an answer is on its way.
- If pi refuses an answer its reason shows and the card stays; if the prompt was already answered (in the terminal, another window) the card says so and goes.

The call in the thread gets one line under it: **"Awaiting approval"** while the prompt is open, then how it ended: "Allowed once", "Allowed for this session", "Always allowed this folder", "Denied", "Denied and stopped", "Answered in the terminal", "Answered in another window", "Denied: the agent was stopped", "Not answered: pi closed the prompt". A call made through another tool (codemode) gets the line under that tool's row; a prompt that names no call shows its line at the end of the thread. The lines last as long as the backend's connection to the pi.

A pi with upstream pi-guardrails, or with no pi-live, keeps the terminal prompt and the line "Waiting for you in the terminal" below.

## When pi waits for you in the terminal

Some of pi's own screens cannot be answered from the browser: a permission confirm, a picker or a form an extension opens (`ctx.ui.select`, `confirm`, `input`, `editor`, `custom`). While one is open, the thread shows one muted line, **"Waiting for you in the terminal"** (with `: <title>` when pi names the dialog), in place of "Working…", and **Open terminal** switches the pane to the Terminal view. Answer it there; the line goes when pi moves on. The composer stays as it is.

A question from `ask_user` is not shown twice: it has its own panel (or, for a pi that does not park it, the read-only card), and the line above stays hidden while either is there. The same goes for an open guardrails card. pi's built-in screens (`/model`, `/tree`, …) are not reported, so they show no line.

## The composer

- The **Send** button sends. So do ⌘+Return and Ctrl+Return, in every mode of the Return key.
- The **+** button (left of the model picker) attaches images: see [Images](#images).
- A draft is kept per terminal, long pastes and images included, and comes back after a reload: see [Drafts](#drafts).
- While the agent works, a **Stop** button shows, and a message you send waits as pending until the agent takes it.
- Model and effort pickers switch pi's model and thinking level.
- A message can be up to 100,000 characters, counted after long pastes are put back in. If it is longer, nothing is sent and a sentence under the box says how long it is.

### The Return key

What Return does is a setting of this browser: the Return key menu (the corner-arrow button) in the sidebar's footer, next to the theme toggle.

| Setting | Return | Shift+Return |
| --- | --- | --- |
| **Automatic** (the default) | Adds a line on a phone or a tablet (a device whose main pointer is a finger), and sends anywhere else. | Adds a line. |
| **Return sends** | Sends. | Adds a line. |
| **Return adds a line** | Adds a line. | Adds a line. |

- A laptop with a touchscreen is still a laptop: Automatic goes by the main pointer, not by whether there is a touchscreen.
- The box asks a phone keyboard to label its Return key to match: "send" where Return sends, a plain Return where it adds a line. How the keyboard draws that is up to the phone.
- A Return that belongs to an input method choosing text (Japanese, Chinese, Korean) never sends.

### Long pastes

Pasting more than 10 lines, or more than 2,000 characters, does not fill the box. The box gets a token such as `[Pasted text #1 · 42 lines]` (or `· 3,412 chars`), and a chip with the same label shows above the box. Typing and shorter pastes work as they always did. Several pastes are numbered 1, 2, 3 in the order they were made; the chips follow the order of the tokens in the text.

- **Tap a chip's label** to open the whole text in a sheet (a panel from the bottom of the screen on a phone, a dialog on a wide screen). **Save** keeps the edit. **Cancel** and Esc close it and drop the edit; a tap outside closes it too, when nothing was edited. **Insert as plain text** puts the text into the box in the token's place, and it is an ordinary typed text from then on. Saving an empty text removes the paste.
- **The ✕ on a chip** takes the paste out, token and all, in every copy of the token if it was copied into the box more than once. Backspace right after a token (or Delete right before it) takes that one token.
- **The token stands for the text** only while it is whole in the box. Type inside it and it becomes plain characters. Cut it and paste it back, in the same box, and it is the same paste again. Once the box is empty, and after every send, the pastes are forgotten and the numbering starts again. A paste whose token is no longer in the box is not kept across a reload.
- **When you send,** every token is replaced by its text, in place, and the whole thing goes to pi as one message. What you typed is trimmed at the start and the end of the message; a paste is sent exactly as it was, spaces and blank lines at its edges included. The thread shows what was sent, not the tokens. If the send fails, the draft stays as it was.
- **Slash commands** are read after the pastes are put back, so a paste that starts with `/compact keep the plan` is the `/compact` command, as if it had been typed.

### Images

Attach a picture and say where it goes in the message. Three ways, all the same from there:

- **Paste** an image (a screenshot copied to the clipboard) into the box. When the clipboard has text as well, the text wins and is pasted as text, as a [long paste](#long-pastes) if it is long; the image is not attached.
- **Drop** files on the box. While they are over it, the box shows "Drop images to attach". A file dropped anywhere else on the chat page is not opened by the browser in place of the app; nothing happens with it. The box is the only place that takes files.
- **Tap +** and pick files. On a phone the picker offers the photo library and the camera.

Each image goes up at once. A marker, `[Image #1]`, goes into the text at the caret (with a space either side where one is needed; a paste replaces what is selected, a drop or the picker adds at the caret), and a chip joins the long-paste chips above the box, in the order of the markers: a thumbnail, "Image #1 · name" and ✕. A bar along the chip's foot shows how far the upload is. **Send waits** until every upload is done; a message of images alone is a message. Move the marker, or write around it, as with any text: `compare [Image #1] with [Image #2]` goes to pi in that order.

- **Tap a chip's label** to see the picture in the viewer (a dialog on a wide screen, the whole screen on a phone): "Image #1" and the file's name, the picture as picked, and **Close** (Esc does the same).
- **The ✕ on a chip** takes the image out: its marker goes with one space beside it, in every copy of the marker. Backspace right after a marker (or Delete right before it) takes that marker, and the chip with it. A marker that is edited into something else is plain text and the chip goes. The image is kept (as a paste is) until the box is empty, so an undo that brings the marker back brings the image with it. Removing an image does not delete its upload; it expires like the others.
- **Numbers** are the image's own, counted up from 1 apart from the pastes' and not used again until the box is emptied or a message is sent. A message takes up to 5 images, each up to 20 MB; the numbers go to 99 within one draft.
- **Refused files** get one sentence under the box each (the same sentence is not said twice) and the other files in the same drop or pick still go ahead. In this order: HEIC or HEIF ("HEIC images can't be sent. Export it as JPEG or PNG."), not a PNG, JPEG, WebP or GIF ("Only PNG, JPEG, WebP and GIF images can be sent."), over 20 MB ("<name> is over 20 MB."), a sixth image ("A message takes at most 5 images."). The backend checks the same again, by the file's bytes.
- **Big pictures are made smaller.** One whose long edge is over 2,000 px is redrawn at 2,000 px by the browser, in its own type (PNG stays PNG; JPEG and WebP at quality 0.9). A GIF and an animated WebP are never redrawn, and neither is a file the browser cannot read: it goes up as it is. One that is still over 20 MB after that is refused as above.
- **A failed upload** takes its chip and marker away and shows the backend's sentence ("Images are off: …", "Cannot reach the backend.", …), also when you were looking at another pane at the time: the sentence is under the box when you come back.
- **What pi is sent** goes one of two ways, and the backend picks one for each message. A message goes **inside the message** (the pictures themselves, as image blocks after the text) when pi-live is 0.3 or later, the message has an image, the model now in use reads images, and the whole message fits the 1 MiB that pi-live takes in one line; the bytes come from the backend's folder, never from the browser. Any other message goes **by paths**: each marker becomes `[Image #1: /path/to/the/file]`, the file in the folder the backend keeps ([Uploaded images](configuration.md#uploaded-images)), and the agent reads it with its `read` tool, as it would a path typed in its own terminal. A message that is too big for the line goes whole by paths, nothing is refused, and the backend writes one line to its log. See [Architecture](architecture.md#images-in-a-message) for why. A path never comes from the browser. A message with images does not go with `/compact`, `/name` or one of pi's own commands ("Images can't go with /compact."); a skill or template is sent like any message.
- **Inside the message the images are numbered again** in the order of the markers in the text: `[Image #2] … [Image #1]`, after you cut and pasted a marker, reaches the agent as `[Image #1] … [Image #2]` with the pictures in that order. The thread shows the same numbers, since it is built from what pi stored.
- **A model that cannot see images** gets a line above the box as soon as a draft has an image: "<Model name> can't see images. They'll be sent as file paths, and the agent may not be able to open them." Send stays on, and the message goes by paths. The line follows the model picker, and says nothing for a model that reads images, for a pi-live older than 0.3 (which sends paths and does not say what its model reads), or when the draft has no image.

In the thread a message shows its markers as chips in the run of the text: an image icon and "Image #1", in the bubble and in the pending bubbles above the box. A message that went inside has no "2 images attached" line under it, since every picture has its chip; a message with pictures and no chips for them (pi dropped one, or it came from pi's own terminal) keeps the line, which counts the images pi itself received as image blocks. **Tap a chip** to open the picture in the viewer. Where it comes from depends on how the message went:

- **Sent by paths:** from the backend's folder, as above. These chips expire.
- **Sent inside the message:** from the session file pi keeps (`GET /api/chat/<terminal>/rows/<row>/images/<n>`), so these chips do not expire, work with the backend's folder off, and are there after the backend restarts or the files have been swept. A message shows chips only when pi kept exactly the pictures its markers name, `[Image #1]` to `[Image #k]` for k pictures; if pi dropped a picture it could not use, or the message came from pi's own terminal, its markers stay plain text. Pi's own notes about a picture (`[Image: original 3000x2000, displayed at 2000x1333. …]`, `[Image converted from … to ….]`, `[Image omitted: …]`) are left out of the bubble. A message waiting in the queue shows its markers as plain text until pi takes it.

- **Expiry.** The backend keeps an image for 48 hours by default (`HERDR_WEB_IMAGE_TTL_HOURS`). After that the chip of a message sent by paths, or of a draft, reads "Image #1 · expired", muted, and the viewer says "This image has expired." The page works it out from the time the backend gave with the row, so no new row is needed; a chip that finds the backend answering 404 for its picture goes muted the same way, and so does every other chip of that picture. A draft whose picture has expired is refused at Send ("Image #1 has expired. Remove it and attach it again.") and stays as it was.
- If the picture fails to load for another reason, the viewer says "This image could not be loaded." and the chip stays as it is.

### Drafts

What is half written in a box is kept in this browser (its local storage, one entry per terminal, under `herdr-web.draft.<the terminal's address>`), so that a reload or a closed tab does not lose it.

- **Saved** about 300 ms after typing stops, and once more when the page is hidden or closed. A draft that is sent, or emptied, is removed. If the browser has no room (or refuses), the draft stays in the page, nothing is said, and a reload will not bring it back.
- **What is kept:** the text, each long paste whose token is still in the text (with its whole text), each image whose marker is still in the text (its id on the backend, its name and number), the two counters, and when it was saved. The pictures themselves are not kept in the browser: a restored chip loads its thumbnail, and the viewer its picture, from the backend, as a sent message's chips do.
- **Comes back** whole after a reload: text, paste chips, image chips. Where an image has expired by then ([Expiry](#images)), its chip is muted and reads "Image #1 · expired", and Send refuses with "Image #1 has expired. Remove it and attach it again."; the draft stays as it was. A picture that had not finished uploading when the page went cannot be found again: its marker is taken out of the text, and a sentence says so ("Image #1 didn't finish uploading. Attach it again.").
- **Dropped when it is not this terminal's:** a terminal that has the address of an earlier one does not get that terminal's draft. That happens when the same web address reaches another core (one started fresh, or a different backend served there): its first terminal is `t1` again, but it was created at another time, and the stored draft says when its terminal was. A core that is stopped and started again keeps its terminals' addresses and creation times, so their drafts stay. A draft not saved for 7 days, and one this version of the page cannot read, are removed when the page loads.
- **While a send waits for its answer** (normally a few milliseconds) the box takes nothing: it is read-only, and paste, drop, the **+** button and the chips' ✕ do nothing, so that nothing typed in that time is lost or sent with the wrong message. The draft's copy in the browser is out for that time too, so a page reloaded in the middle of a send shows an empty box (the message goes once, if it goes at all). When the send succeeds the draft is gone, wherever you are in the app by then. When it fails the box is editable again with the draft as it was, and it is saved again a moment later.
- **Not kept:** the sentence under the box (a failed send, an upload that failed or was refused, a message that is too long), and the bytes of a picture that is still uploading. Drafts belong to one browser: another browser or device does not see them, and two tabs of one browser do not follow each other (the last one to save wins). One rule covers every case: a tab takes out only a copy it saved or loaded itself (when its send starts or succeeds, when its box is left empty, when the browser will not take a write), so none of those takes out a draft the other tab saved since; and saving text replaces whatever is stored, so a failed send's draft, or the next edit, overwrites the other tab's.

### Slash commands

| You type | What happens |
| --- | --- |
| `/compact [instructions]`, `/name <name>` | Sent to pi as actions. |
| A skill, a prompt template, or an extension's command | Sent to pi as a message, which pi runs. |
| One of pi's own commands (`/new`, `/resume`, `/model`, `/settings`, `/reload`, `/quit`, …) | Typed into the terminal. pi runs it a few seconds later, and the composer offers **Show terminal**. Commands that open a picker in pi switch the pane to Terminal. |

Some of pi's own commands have no extension API at all (`/login`, `/settings`, `/share`, `/export` and others), so the terminal is the only way to run them.
