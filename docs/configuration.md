# Configuration

Everything is set through environment variables. The backend also reads a `.env` file at the repository root if one exists (it is git-ignored).

## Backend

| Variable | Default | Meaning |
| --- | --- | --- |
| `HERDR_WEB_PASSPHRASE` | (required) | The sign-in passphrase. The backend will not start without it. Changing it signs every device out. |
| `HERDR_WEB_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | Web origins allowed to call the backend, comma-separated. |
| `PORT` | `7420` | The backend's port. It listens on `127.0.0.1` only. |
| `HERDR_WEB_BUILD_ID` | git short hash | The build id the backend reports. |
| `HW_HERDR_APP_SHARED` | `~/.config/herdr-app/shared.json` | herdr-app's shared file. Agent groups, agent names and space colours for the sidebar come from it. The backend watches it and never writes it. |
| `HC_SOCKET`, `HC_SESSION` | | Which core to connect to (see below). |
| `PI_LIVE_DIR` | | pi-live's folder (see below). |
| `HERDR_WEB_IMAGE_TTL_HOURS` | `48` | How long an uploaded image is kept, in hours, counted from when it was uploaded. A number above 0, written in plain digits; fractions are allowed (`0.5`). Anything else, `0` and `1e3` included, stops the backend with a message. |
| `HERDR_WEB_IMAGE_DIR` | `<tmpdir>/herdr-web-images-<uid>` | The folder uploaded images are kept in (see below). Tests set it, so they keep away from your own. |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | pi's agent folder, used to find pi-live's folder. |

### Which core

The backend uses the first of these sockets that exists:

1. `HC_SOCKET`
2. `$XDG_RUNTIME_DIR/herdr-core/<session>.sock`
3. `/run/user/<uid>/herdr-core/<session>.sock`
4. `$XDG_STATE_HOME/herdr-core/<session>/<session>.sock` (`XDG_STATE_HOME` defaults to `~/.local/state`)

`<session>` is `HC_SESSION`, which defaults to `default`.

### Which pi-live folder

pi-live writes one `<session id>.json` per running pi into a folder. The backend watches that folder and connects to each pi's socket. It takes the first of these:

1. `PI_LIVE_DIR`
2. `dir` in `<agent dir>/pi-live.json`
3. `<agent dir>/live`

`<agent dir>` is `PI_CODING_AGENT_DIR`, or `~/.pi/agent` when that is unset. pi-live and the backend must agree on the folder.

### Uploaded images

The backend keeps the images it is sent (`POST /api/images`) in one folder, `<tmpdir>/herdr-web-images-<uid>`: under `/tmp` on Linux, under `/var/folders/…` on macOS. An agent reads an image from there by its path. The backend says which folder at start:

```
images: keeping uploads for 48 hours in /private/var/folders/15/…/T/herdr-web-images-501
```

- **The folder's checks.** It is made with mode 700 when it is missing. At start, and again before each upload, it has to be a real folder (not a symbolic link), owned by the backend's user, with no permission for group or other. `/tmp` is shared with other users on Linux, so this matters. A folder that fails turns images off: one log line saying why (`images: off, … is a symbolic link, not a folder`), and every image request answers 503 with "Images are off: …". The rest of the backend runs as usual.
- **The files.** Each is named `<id>` (16 random bytes in base64url, then `.png`, `.jpg`, `.webp` or `.gif`) with mode 600. The folder is the only record; the backend keeps no list.
- **Expiry.** A file whose modification time is older than `HERDR_WEB_IMAGE_TTL_HOURS` is deleted. The sweep runs at start and every 10 minutes, and a file past its lifetime is treated as gone before the sweep reaches it. Removing an image from the composer does not delete its upload; the sweep does.
- **What the agent is sent.** A message with images carries each one as `[Image #1: <path of its file>]` in its text, with the path the log line shows. The chat shows the message with `[Image #1]` again.
- **The path is the logged one.** The backend names a file by the folder as it logs it, with symbolic links resolved. On macOS `/tmp` and `/var` are links into `/private`, so the path in the log starts with `/private/…`.

#### pi-guardrails

The backend writes no pi configuration. This is needed only if you have turned path access on (`features.pathAccess`): it is off by default, and then nothing asks. With it on, `read` of a file in the images folder is a path outside the workspace, so pi-guardrails prompts for every image unless the folder is allowed in `~/.pi/agent/extensions/guardrails.json` (for every project), or in a project's `.pi/extensions/guardrails.json`. Add this to the `pathAccess` part of the file, and leave `features` as it is:

```json
{
  "pathAccess": { "allowedPaths": [{ "kind": "directory", "path": "<the folder the backend logs>" }] }
}
```

- Path access is **off** unless `features.pathAccess` is on (`pathAccess: false` in pi-guardrails' `src/shared/config/defaults.ts`). While it is off, nothing asks and `allowedPaths` does nothing. The snippet does not turn it on; with it on, pi-guardrails asks before every `read` outside the workspace that is not listed.
- Give the path exactly as the backend logs it. pi-guardrails matches the path as it is written in the call, with no links resolved, so on macOS `/var/folders/…` or `/tmp/…` in the config does not cover `/private/var/folders/…` or `/private/tmp/…`, and the prompt still appears.
- A prompt that does fire is shown in the chat as the approval card.
- A project's own config is read only when the project is trusted (`/trust`, or `pi -a` for one run).

## Web app

| Variable | Default | Meaning |
| --- | --- | --- |
| `NEXT_PUBLIC_BACKEND_URL` | port 7420 on the host the page was opened from | Where the backend is. It is fixed at build time (`pnpm web build`). |

The default follows the page's host on purpose. A fixed `127.0.0.1` would be a different site from `localhost`, and the browser would not send the sign-in cookie.

To open the app from another address, add that address's origin to `HERDR_WEB_ORIGINS`. If you forget, the sign-in page tells you that the backend refused the page. If the backend is not running at all, it says that instead.

### In the browser

The Return key setting (Automatic, Return sends, Return adds a line) is not a backend or build setting. It is kept in this browser's local storage, like the theme, and is changed from the Return key menu in the sidebar's footer, next to the theme toggle. What each choice does is in [chat.md](chat.md#the-return-key).

Drafts have no setting either: they are kept in this browser's local storage, as [chat.md](chat.md#drafts) describes.

Images have no setting in the browser. How long the backend keeps them, and where, are `HERDR_WEB_IMAGE_TTL_HOURS` and `HERDR_WEB_IMAGE_DIR` above; what the composer does with them is in [chat.md](chat.md#images).

## Debugging endpoints

```sh
curl 127.0.0.1:7420/health                    # core version, connection state, seq; no sign-in needed
curl -c jar -H 'Content-Type: application/json' -d '{"passphrase":"…"}' 127.0.0.1:7420/api/login
curl -b jar 127.0.0.1:7420/terminals          # live terminals and machines, like `hc ls --json`
curl -b jar '127.0.0.1:7420/terminals?all=1'  # finished terminals too, like `hc ls --all`
```

`/health` includes `error` only when you send the sign-in cookie. `/terminals` is for debugging and is not part of the browser protocol. The browser protocol is in [packages/protocol/PROTOCOL.md](../packages/protocol/PROTOCOL.md).
