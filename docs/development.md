# Development

Needs Node 24 and pnpm. The repository is a pnpm workspace built with turbo.

## Layout

| Path | Package | What it is |
| --- | --- | --- |
| `apps/backend` | `backend` | The backend: an Express process on `127.0.0.1` beside core. |
| `apps/web` | `web` | The Next.js app (App Router, Tailwind v4, shadcn/ui on Base UI). |
| `packages/core-client` | `@herdr-web/core-client` | The herdr-core client: framing, JSON-RPC, the terminal store, reconnect, socket discovery. `types.ts` is hand-written from `hc schema` (core 0.1.21). |
| `packages/protocol` | `@herdr-web/protocol` | Message types and validation for the browser protocol ([PROTOCOL.md](../packages/protocol/PROTOCOL.md)). |
| `packages/agents` | `@herdr-web/agents` | Chat rows, the `Thread` adapter and the pi-live client ([README](../packages/agents/README.md)). |
| `scripts/` | | The scratch core scripts (below). |
| `research/` | | Background findings behind early decisions. |
| `design/reference/` | | The two screenshots the UI follows. |

Places to start in the web app: `src/lib/store.ts` (applies the backend's snapshot and changes), `src/lib/live.ts` (main socket), `src/lib/model.ts` (spaces, tabs and panes), `src/lib/agents.ts` (agent state), `src/lib/chat/` (chat feed, actions, grouping), `src/lib/terminal/` (terminal socket), `src/components/`.

## Run for development

```sh
pnpm install
pnpm build
HERDR_WEB_PASSPHRASE='…' pnpm backend dev   # rebuilds and restarts on change; 127.0.0.1:7420
pnpm web dev                                # Next dev server
```

Development-only pages (a production build answers 404):

- `/dev/chat`: the chat on fixtures. Every kind of row, long and empty threads, a recorded turn played back, a streaming measurement, the `ask_user` lines and panel in each mode (the `ask-…` scenarios), and pi waiting on a dialog of its own (the `waiting-…` scenarios).
- `/dev/shell`: the sidebar on fixtures. Several machines, one unreachable, and switches for many agents or spaces.

## Tests

```sh
pnpm lint          # typecheck
pnpm test          # unit tests; no core needed
pnpm test:e2e      # browser tests on a scratch core and a stand-in pi-live
pnpm test:agents   # a real pi on a scratch core (needs hc, pi and a local model)
```

`pnpm test:e2e` needs, once: `pnpm build` and `pnpm --filter web exec playwright install chromium`. It starts its own scratch core, backend (port 18420) and web server (port 14000, build folder `.next-e2e`), so it can run beside your dev servers.

Playwright runs `shell.spec.ts` first, as its own project (`shell-first`), because it needs a fresh core document; a run of single specs runs it too unless you pass `--no-deps`. Filename order alone doesn't decide what runs when: Playwright groups specs by their `test.use` options. Keep `zz-*-attack` specs free of `test.use`, so they stay last.

The specs, in `apps/web/e2e/`:

| Spec | Checks |
| --- | --- |
| `shell.spec.ts` | Sign-in, a new terminal showing as a tab without a reload, the banner when core stops. |
| `terminal.spec.ts` | Typing, resizing (`stty size` matches), Ctrl-C stopping a flood, recovery from a backend restart, a shell exiting. |
| `terminal-ops.spec.ts` | Start, kill, pin, and seen while the page is shown or hidden. |
| `terminal-fit.spec.ts` | Rows end inside the pane at 768 and 1440 px, light and dark; the scrollbar style. |
| `terminal-chat.spec.ts` | The whole chat against a stand-in for pi-live (`e2e/stand-in.ts`) playing a recorded turn: hints, streaming, tools, stop, model and effort, slash routing, disconnect and reset, seen. |
| `terminal-ask.spec.ts` | `ask_user` in the chat against the same stand-in: the panel for a single choice, several, a comment, typing and a batch with a skip, a refused answer and then a good one, an answer that comes too late, a second tab, and a prompt cancelled at the keyboard. The shell-first project runs before this spec adds a space. |
| `terminal-waiting.spec.ts` | The "Waiting for you in the terminal" line against the stand-in, which sets `state.waitingForUser`: it shows with its title, Open terminal switches the view, it goes when the state clears, and it never shows beside an `ask_user` prompt. The shell-first project runs before this spec adds a space. |
| `terminal-composer.spec.ts` | The composer against the stand-in, which records each `send` the backend asks for: what Return, Shift+Return, Cmd or Ctrl+Return and the Send button send, the Return key setting from the sidebar, a long paste put back in place on send, one edited in its sheet, a token cut and pasted back, a paste that starts with `/compact` (the command), the 100,000-character limit, and a phone's touch context. Named like `terminal-ask.spec.ts`, for the same reason. |
| `terminal-images.spec.ts` | Images against the real backend and the stand-in: a pasted screenshot and a picture from the picker reach pi as `[Image #n: <path>]` in the order of their markers, in the backend's folder (mode 600, `HERDR_WEB_IMAGE_DIR` under the scratch root); the real downscale (a 2400 px PNG is stored at 2000, a GIF as it is); the bubble's chips open the real pictures through the sign-in cookie (a request with no cookie gets 401), also after a reload; a file the browser lets through and the backend refuses by its bytes; on a phone; and the lifetime: the backend restarted with `HERDR_WEB_IMAGE_TTL_HOURS=0.001` sweeps the files, the chip reads "expired", and a draft that still holds the image is refused with its sentence. The backend is restarted again with the default lifetime when it is done. Named like `terminal-ask.spec.ts`, for the same reason. |
| `terminal-drafts.spec.ts` | Drafts against the real backend and the stand-in (DEV-46): text, a long paste and a picture come back after a reload (the paste whole, the thumbnail and the viewer's picture from the backend with the cookie), go to pi in one message with the picture's path, and are gone after the send and another reload; a frame recorder checks that no empty box is painted on the way; on a phone (390 px, touch); a picture still uploading when the page went is said so and its marker is gone; a page reloaded while a send waits (held at the stand-in) shows an empty box and the message goes once; a picture that expired while the draft waited (a restart with a tiny `HERDR_WEB_IMAGE_TTL_HOURS`) shows "Image #1 · expired", Send says why, the draft is kept, and taking it out lets the message go; stored drafts that must not load (6 days old kept, 8 days, another `created_ms`, broken, another version, another terminal untouched); storage that throws on write. Screenshots `/tmp/hw-shots/dev46-*`. |
| `chat-dev.spec.ts`, `chat-paging-blank.spec.ts`, `groups-dev.spec.ts` | `/dev/chat` on fixtures, no core: screenshots, scrolling and paging, streaming into 2,000 rows (longest frame under 100 ms), groups opening within 200 ms. |
| `ask-dev.spec.ts` | `/dev/chat` on fixtures, no core: every state of an `ask_user` line, and the panel in each mode, light and dark, at 1440 and 390 px, with screenshots (`/tmp/hw-shots/dev34-*`). |
| `waiting-dev.spec.ts` | `/dev/chat` on fixtures, no core: the waiting line with and without a title, Open terminal, hidden behind an `ask_user` prompt or card; light and dark at 1440 and dark at 390, with screenshots (`/tmp/hw-shots/dev39-*`). |
| `link-dev.spec.ts` | `/dev/chat` on fixtures, no core: pi-link messages received (grouped, folded, a batch that cannot be split), sent (sent, not delivered, sending), `link_list`, compaction lines, and another extension's message as a notice; light and dark at 1440 and dark at 390, with screenshots (`/tmp/hw-shots/dev40-*`). |
| `todo-dev.spec.ts` | `/dev/chat` on fixtures, no core: the todo card above the composer with every status, a long list that folds and opens, collapsed, no card for an empty list, and a list written, worked, finished and dropped across a turn; light and dark at 1440 and dark at 390, with screenshots (`/tmp/hw-shots/dev41-*`). |
| `approval-dev.spec.ts` | `/dev/chat` on fixtures, no core: the guardrails card for a command and a path (grants menu, a disabled "always"), the tap guard, Enter, Esc and ⌘/Ctrl+Enter, Deny and stop, a long command folding, two open, the line under a call, a nested call's line under its parent, an unnamed one at the end, and every past line; light and dark at 1440 and dark at 390, with screenshots (`/tmp/hw-shots/dev42-*`). |
| `composer-dev.spec.ts` | `/dev/chat` on fixtures, no core: the Return key in a desktop context and in a phone's (`hasTouch` and `isMobile`, so `(pointer: coarse)` matches): Automatic, the setting from its menu and kept across a reload, Cmd or Ctrl+Return, a key that is part of composing; and a long paste as chips and the sheet that edits it (Save, Cancel, Esc, a tap outside, remove, Insert as plain text), light and dark at 1440 and 390 px, with screenshots (`/tmp/hw-shots/dev44-*`). The user's line in the thread is the check here. |
| `images-dev.spec.ts` | `/dev/chat` on fixtures, no core (a made-up upload; the picture of an id is answered by the spec, and the rows with `imageIds` are put into the thread): the picker, a real clipboard paste and a drop each add an image; the chips, Remove and deleting a marker; the refusal sentences and a sixth image; Send waiting for the uploads; the bubble's and the pending chips with an expired one muted, the viewer (Close, Esc, a 404 learned, expired) and the full-screen one on a phone; and files dragged over the page, which only the composer's box takes. The drags are the browser's own (`Input.dispatchDragEvent`, files from disk; `e2e/images.ts`). Light and dark at 1440 and 390 px, with screenshots (`/tmp/hw-shots/dev45-*`). |
| `terminal-inline-images.spec.ts` | Images inside the message (DEV-47) against the real backend and a stand-in that is a pi-live 0.3 (the models Alpha, which reads images, and Beta, which does not), plus an older one: a pasted screenshot and a picked picture reach pi as `content` (one text block, then the stored files' bytes, no `text`); two markers swapped by cut and paste go out renumbered with the pictures in that order; the bubble's chips open the pictures from the session file (`GET /api/chat/<terminal>/rows/<row>/images/<n>`, sniffed type, a request with no cookie gets 401), also after a reload; Beta shows the warning above the box (one sentence, Send stays on, it follows the model picker) and the message goes by paths, Alpha brings the inline send back; an older pi-live gets paths and no warning; two pictures too big for a pi-live line go by paths whole (the connection is not ended) and the next small one goes inside; on a phone; and the lifetime: with the backend restarted at `HERDR_WEB_IMAGE_TTL_HOURS=0.001` a message sent by paths reads "expired" while one sent inside still shows its pictures. Restores the default lifetime when it is done. Named like `terminal-images.spec.ts`, for the same reason. Screenshots `/tmp/hw-shots/dev47-*`. |
| `stand-in-images.spec.ts` | The stand-in itself (DEV-47), with no browser and no backend: what it says as a pi-live 0.2 and as a 0.3 (`images` among the features, `input` on the models), what it makes of a `send` with `content` (recorded as given, written to its session file, an empty text block ahead of an image-only message), that a 0.2 answers `content` with "There is nothing to send.", and that a client line over 1 MiB ends the connection as pi-live does. The browser specs rely on all of it. |
| `shell-dev.spec.ts` | `/dev/shell` on fixtures, no core: the sidebar's layout. |
| `zz-*-attack.spec.ts` | Adversarial checks of the shell, the terminal and the chat. Some restart the backend; they must run after other specs. |

`pnpm test:agents` runs pi for real: once with the agents package alone, once through the backend, three times in a browser (`apps/web/e2e-live/`; the second and third, `ask-live.spec.ts` (answers `ask_user` prompts) and `waiting-live.spec.ts` (a confirm of an extension's tool), use the Claude model of the relay in `~/.pi/agent/models.json`, which it only reads). What it covers and the rules it keeps (only the local model for the first three, nothing touched under `~/.pi`) are in [packages/agents/README.md](../packages/agents/README.md#pnpm-testagents).

Screenshots from the browser tests go to `/tmp/hw-shots/`.

Every backend a test starts is given its folders explicitly, under `/tmp`: `PI_LIVE_DIR` for pi-live's and `HERDR_WEB_IMAGE_DIR` for the uploaded images. Left to its default, a backend would use `~/.pi/agent/live` and `<tmpdir>/herdr-web-images-<uid>`, which are your own. The scratch scripts set both (below). In `apps/backend/test/`, `startHarness` makes an image folder of its own (`imageDirIn()`), and a test that starts `dist/index.js` passes one; `no-forbidden-calls.test.ts` fails a test file that does not.

## Scratch core

Anything that starts, labels, types into or kills a terminal, or stops a core, runs against a scratch core, never your real one. Inside a herdr terminal a bare `hc` means the real core, so two scripts make the scratch one the only choice:

```sh
scripts/scratch-run hc server start              # start the scratch core
scripts/scratch-run hc run --bg sleep 100        # a terminal in it
scripts/scratch-run pnpm backend start           # the backend, talking to it
scripts/scratch-run hc label t1 a=b && scripts/scratch-run hc kill t1
scripts/scratch-stop                             # done: keep off and kill each terminal, stop the core
scripts/scratch-stop --delete                    # the same, then remove the scratch root
```

`scratch-run <command…>` runs the command with these environment changes:

- **Removed:** `HC_SOCKET`, `HC_SCOPE`, `HC_TERMINAL_SOCKET`, `HC_TERMINAL_ID` and `XDG_RUNTIME_DIR`.
- **Set:** `HC_SESSION=herdr-web-test`, `XDG_STATE_HOME=<root>/state`, `XDG_CONFIG_HOME=<root>/config`, `PI_LIVE_DIR=<root>/live` and `HERDR_WEB_IMAGE_DIR=<root>/images`. The backend makes the last one itself, with mode 700, and refuses a folder that is anything else.

So a pi or backend started this way never sees `~/.pi/agent/live`, and a backend never keeps images in your own image folder.

The root is `$HW_SCRATCH`, default `/tmp/hw-scratch`. Give each agent its own. The root must be under `/tmp`, and anything else is refused. Put the script in front of every command instead of exporting an environment, and chain with `&&`.

`scratch-stop` turns keep off and kills each live terminal, stops the core, then waits up to 10 s for every process to let go of the root. If a process still holds a file there, the script prints its pid and exits with status 1. It never stops a process by name, and never calls `hc` while the core is down, because any `hc` command starts one. Node code builds the same environment with `scripts/scratch-env.mjs`.

### A pi on the scratch core

```sh
scripts/scratch-run hc server start
HERDR_WEB_PASSPHRASE=<something> scripts/scratch-run pnpm backend start
pnpm web dev
scripts/scratch-run hc run --bg --name try-pi --cwd /tmp/hw-scratch/work --label herdr.space=<space id> \
  -- pi -ne -e <provider extension, if the model needs one> -e "$PWD/node_modules/pi-live" \
  --no-mcp --no-skills --no-prompt-templates --no-context-files --session-dir /tmp/hw-scratch/pi-sessions --model <a cheap or local model>
```

- `node_modules/pi-live` is a pinned devDependency, loaded for that run only with `-e`.
- A pi that asks questions needs `-e "$PWD/node_modules/pi-ask-user"` too (a pinned devDependency, the Trex-Hub fork that parks its prompts on pi-live). **Test pis load both extensions.** The fork's `package.json` lists its own copy of pi-live at `./node_modules/@dev8-npm/pi-live/index.ts`, which pnpm does not create, so `-e node_modules/pi-ask-user` alone has no pi-live and the prompt is never parked. A test pi that does not ask questions needs only pi-live.
- pnpm refuses the fork's git dependency on pi-live unless `blockExoticSubdeps: false` is set in `pnpm-workspace.yaml`. The lockfile pins both packages to exact commits.
- `-ne` keeps your other extensions out.
- `--session-dir` keeps the test's sessions out of `~/.pi/agent/sessions`.
- Without a `herdr.space` label, the terminal is listed under its machine.

## Pinned versions

xterm.js is pinned exactly, because the kitty keyboard protocol exists only in the 6.1 betas:

| Package | Version |
| --- | --- |
| `@xterm/xterm` | `6.1.0-beta.337` |
| `@xterm/addon-fit` | `0.12.0-beta.333` |
| `@xterm/addon-webgl` | `0.20.0-beta.330` |
| `@xterm/addon-unicode11` | `0.10.0-beta.331` |
| `@xterm/headless` (tests only) | `6.1.0-beta.335` |

These shadcn/ui components are kept exactly as generated: `message`, `bubble`, `message-scroller`, `trace`, `code-block`, `collapsible`, `hover-card`, `progress`, `select`, `textarea`, `input-group`, `button`, `dialog`. The thread's windowing, the live tail, the markdown wrapper, the composer and the context ring are written here.
