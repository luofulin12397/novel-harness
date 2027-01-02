# Novel Harness Isolated Runtime (Dev Container + Herdr)

This repository includes a dedicated, reproducible Linux runtime under `.devcontainer/` so long-form novel generation runs completely isolated from your host machine's personal Skills, MCP servers, global `AGENTS.md`/`GEMINI.md`, and day-to-day environment drift.

## 1. Architecture

```text
Host (Windows / macOS / Linux)
  └── Existing Herdr (single control plane for local/* and novel/*)
        │  hc machine add --name novel --via "docker.exe exec -i -u novel novel-runtime sh -c"
        ▼
Docker Container: novel-runtime (Dev Container, non-root user `novel`)
  ├── Herdr Core (`hc`, `herdr-core`) + mounted `.devcontainer/templates/*.md`
  ├── Antigravity CLI (`agy`, Google OAuth subscription)
  ├── Codex CLI (`codex`, ChatGPT subscription, file credential store)
  ├── Node.js 22 + Git + `novel` CLI (`dist/cli/index.js` on Linux volume)
  └── Clean `/home/novel` discovering ONLY `/workspace/novel-harness/skills/`
```

### Design Principles

1. **Single source of truth for workflow rules**: Business and craft rules live strictly in `skills/novel-*/SKILL.md`. Herdr Templates under `.devcontainer/templates/` are thin launch wrappers (agent, model, mode, skill pointer, handoff instruction) and never duplicate skill rules.
2. **One committer per book**: Run one `orchestrator` per Book Workspace to serialize `novel stage commit`; critics can run in parallel in fresh contexts.
3. **Three separate isolation layers**:
   - *Environment isolation*: clean container `HOME`, zero host skills/MCP/dotfiles/SSH agent/Docker socket.
   - *Write isolation*: controlled via CLI flags and protocol boundaries (see Section 5).
   - *Information visibility (anti-spoiler)*: controlled via `novel context build` packs, fresh Herdr sessions per role, and `novel-reader-critic` read constraints.

## 2. Persistent Volumes

| Volume | Container Path | Purpose |
| :--- | :--- | :--- |
| `novel-codex-home` | `/home/novel/.codex` | Codex `config.toml` (`cli_auth_credentials_store = "file"`) and `auth.json` |
| `novel-gemini-home` | `/home/novel/.gemini` | AGY OAuth credentials, CLI settings, and `config/skills.json` |
| `novel-herdr-config` | `/home/novel/.config/herdr-core` | Herdr Core user config (`templates/` is bind-mounted read-only from `.devcontainer/templates`) |
| `novel-herdr-state` | `/home/novel/.local/state/herdr-core` | Herdr terminal state and history |
| `novel-node-modules` | `/workspace/novel-harness/node_modules` | Linux-native dependencies (avoids cross-OS bind-mount overhead) |
| `novel-dist` | `/workspace/novel-harness/dist` | Linux-native compiled CLI output (fast CLI spawns in tests & workflows) |

Back up `books/` independently (e.g., separate Git repo or versioned backup tool such as Restic). Rebuilding or recreating the container preserves login state and volumes.

### Read-only runtime check

Run this in the project root on the host with access to the intended Docker Desktop engine. The command uses the current Docker context.

```powershell
npm.cmd run runtime:check
```

Use `npm run runtime:check` on Linux or macOS. The check inspects the fixed container `novel-runtime`. It does not build, launch, restart, change permissions, or dispatch a model request. It prints a short JSON report and a local explanation. Share only the JSON report for troubleshooting.

- `docker-denied` means the calling process cannot inspect Docker. The container may still be running. A host CLI login does not establish container login status.
- `unexpected-config` stops the probe before executing commands in the container. Check the Compose service label, user, privileged flag, project and dependency mounts, isolated account volumes and read-only template mount.
- `remote-exec-failed`, `remote-timeout` or `invalid-probe` means the container probe did not return usable results. Check `docker exec -u novel novel-runtime node --version` before changing the build.
- `local-build-missing`, `remote-build-unreadable` and `build-mismatch` stop account checks. The probe compares the lockfile, diagnostic script and selected compiled CLI, MCP, authorization and handoff modules. For remote failures, look at each file in `issues`. Missing files have code `ENOENT`, permission errors have `EACCES` or `EPERM`, and changed files show `different`. If only compiled files are missing or different, wait until the runtime is idle and run `docker exec -u novel -w /workspace/novel-harness novel-runtime npm run build` to update the independent dist volume. Run the check again. Matching samples alone cannot prove full build parity or identical workspace identity.
- `inspected` reports Herdr CLI availability and the recognized login status of each agent. Unrecognized output and API key authentication do not count as confirmed subscription logins. The command returns zero when Herdr and at least one recognized login are present. This does not verify model access, tool isolation, cancellation or recovery. Keep automatic dispatch disabled until a separate isolated test confirms those capabilities.

### Optional Codex subscription smoke test

Run `npm.cmd run runtime:probe` from the Windows project root to send **one synthetic editing request** using the container's ChatGPT login. This consumes subscription usage. The command first repeats the read-only check and stops unless it recognizes the ChatGPT login and matching build. An unknown AGY status includes a diagnostic category and does not block this Codex-only test.

The client uses a fixed prompt, the container's /tmp directory, ephemeral mode, a read-only sandbox and disabled shell, apps, plugins, hooks, web search and subagents. It does not pass book files to the CLI. The existing container still has a mounted project. This test cannot establish filesystem isolation. Only event flags, exit status and overall elapsed time are printed. A completed result requires an observed thread, one completed turn and the exact expected edit. There is no automatic retry. After timeout or disconnect, check runtime activity before any new request.

This checks the direct CLI only. It does not test Herdr background sessions, cancellation, agent tool permissions, or recovery from a container restart. Do not enable automatic manuscript dispatch based on this result alone.

### Optional Studio disconnect test

After a successful smoke test, run `npm.cmd run runtime:reconnect` on the host. Each invocation uses one additional Codex subscription turn after preflight. This uses a temporary synthetic book with a test baseline and a single authorized excerpt. The only model input is the same fixed sentence and instruction as the smoke test. No live book or user-specified prompt is accepted.

The host test process owns the Docker CLI connection. A separate temporary Studio listener is closed after the turn starts. For a successful result, the answer must arrive in a later data batch after that listener has closed. The host imports only the exact expected edit through the handoff checks. A new Studio listener reads the candidate and checks the book, note, local task, hashed thread receipt and unchanged original. Temporary data is removed on normal exit. A buffered reply is inconclusive. No automatic retries are made.

The timing fields `threadMs`, `progressMs` and `elapsedMs` are relative to the dispatch attempt. `reconnectMs` measures the new listener startup and verification. A completed result only tests loss of the Studio connection with the host test process still alive. It does not demonstrate independent Herdr execution, resuming a terminated worker, or surviving a Docker restart. Run `node --test scripts/check-reconnect.mjs` after building for offline tests with simulated events.

## 3. First-Time Setup

### Step 1: Start the container

```powershell
docker compose -f .devcontainer/compose.yaml up -d --build
```

> Prefer starting with `docker compose` or `@devcontainers/cli` rather than IDE auto-attach features that inject host dotfiles, SSH agents, or personal extensions.

### Step 2: Sign in once (subscription OAuth, persisted in named volumes)

```powershell
# Antigravity CLI (open URL in host browser, paste auth code back into terminal)
docker exec -it -u novel novel-runtime agy login --no-browser

# Codex CLI (open URL and confirm one-time device code)
docker exec -it -u novel novel-runtime codex login --device-auth
```

Verify both logins:

```powershell
docker exec -u novel novel-runtime sh -c "agy login --status && codex login status"
```

### Step 3: Register the container in host Herdr

On Windows:

```powershell
hc machine add --name novel --via "docker.exe exec -i -u novel novel-runtime sh -c"
hc machine ls
```

On macOS / Linux, replace `docker.exe` with `docker`.

### Step 4: Install dependencies and build the `novel` CLI inside the container

```powershell
hc exec --on novel --cwd /workspace/novel-harness -- sh -c "npm ci && npm run build && chmod +x dist/cli/index.js"
hc exec --on novel --cwd /workspace/novel-harness -- npm test
```

## 4. Daily Usage with Herdr Templates

List all available role templates inside the isolated container:

```powershell
hc exec --on novel -- hc templates
```

Available templates (matching `skills/novel-orchestrator/references/model-routing.md`):

| Template | Agent & Default Model | Role |
| :--- | :--- | :--- |
| `orchestrator` | `agy --model gemini-4-neon-medium --mode accept-edits` | Sole book coordinator & final committer; spawns strict 4-step workers |
| `planner` | `agy --model gemini-4-neon-medium --mode accept-edits` | L0–L4 prewriting, Canon, Part budgets, Event chains, chapter outlines |
| `drafter` | `agy --model gemini-helium-medium --mode accept-edits` | Chapter drafting from Context Pack (switch to `gemini-4-neon-medium` for climaxes) |
| `archivist` | `agy --model gemini-helium-low --mode accept-edits` | State Delta extraction and `novel stage submit` |
| `consistency-critic` | `agy --model gemini-4-neon-medium --mode accept-edits` | Independent continuity & Delta evidence audit |
| `reader-critic` | `agy --model gemini-4-hydrogen-medium --mode accept-edits` | Independent first-time reader audit (no spoilers / outlines) |
| `chief-editor` | `codex --no-daemon --sandbox danger-full-access --ask-for-approval never` | Cross-family 10-chapter / Part-milestone holistic audit & L2–L3 red team |

Example: launch an isolated orchestrator for a book from Windows Herdr:

```powershell
hc run --bg --on novel --name book-lead --cwd /workspace/novel-harness orchestrator "Run strict 4-step chapter loop for books/<my-book>."
```

> Note: On the very first interactive TUI launch of `agy` inside a fresh volume, attach once (`hc attach novel/book-lead` or via the Herdr UI) to complete the one-time theme and Terms of Service prompt.

## 5. Verified Engineering Caveats

1. **LF Line Endings & Content Hashes**: `novel-harness` hashes Markdown files and validates LF line numbers and UTF-8 byte offsets. `.gitattributes` enforces LF across the repo. On Windows clones, keep `git config --local core.autocrlf false` and let the Linux container act as the sole writer for active books under `books/`.
2. **Codex Nested Sandbox (`bubblewrap`) Inside Docker**: Standard unprivileged Docker containers block nested `unshare(CLONE_NEWUSER)` via default seccomp, so `codex --sandbox read-only` fails to spawn `bwrap` and falls back to interactive approval prompts. Because `novel-runtime` itself is already an isolated non-root container without host credentials or Docker socket access, `chief-editor.md` uses `--sandbox danger-full-access --ask-for-approval never` and enforces read-only behavior via the skill protocol.
3. **Critic Write Scope**: Currently `novel-consistency-critic` and `novel-reader-critic` call `novel review record` / `revoke` directly. If you later move review registration to `orchestrator`, you can further tighten critic templates to read-only modes.
4. **Proxy Configuration**: Docker Desktop generally inherits host networking cleanly. If you need an explicit host proxy, create `.devcontainer/.env` (untracked) with:
   ```dotenv
   NOVEL_HTTP_PROXY=http://host.docker.internal:29001
   NOVEL_HTTPS_PROXY=http://host.docker.internal:29001
   ```
   and recreate the container (`docker compose -f .devcontainer/compose.yaml up -d --force-recreate`) so the container-level environment stays fixed across Herdr reconnects.
5. **Rebuilding / Upgrading CLI Versions**: Update `CODEX_VERSION` or `HC_VERSION` in `.devcontainer/compose.yaml` and run `docker compose -f .devcontainer/compose.yaml up -d --build --force-recreate`. OAuth volumes are preserved across rebuilds; monitor long-term token refresh periodically.

## 6. Google Cloud 24/7 Deployment & Visualization (`novel-gcp`)

For unattended 24/7 generation (continues running even when your laptop is closed), run the same clean stack natively on a dedicated Debian Linux VM on Google Cloud (no nested Docker needed; native `systemd` lingering and kernel `bubblewrap` `--sandbox read-only` work out of the box).

### Verified VM Spec & Setup

- **Instance**: `novel-vm` (`e2-medium` 2 vCPU / 4 GB RAM, Debian 13, 30 GB balanced PD, `us-central1-c`, ~$27.46/mo covered by GCP credits).
- **SSH Alias**: `~/.ssh/config` host `novel-gcp` using dedicated key `~/.ssh/id_ed25519_gcp_novel` (`User novel`).
- **24/7 Persistence**: `sudo loginctl enable-linger novel` (Herdr reports `keeps_running_after_logout: true`).
- **Herdr Integration**:
  ```powershell
  hc machine add novel-gcp --name novel-gcp
  herdr-app do space.new --name "novel-gcp" --machine novel-gcp --folder /home/novel/novel-harness
  ```
- **Native Read-Only Critic Sandbox**: Because `bwrap` works natively on the VM, `~/.config/herdr-core/templates/chief-editor.md` uses `codex --no-daemon --sandbox read-only --ask-for-approval never`.

### Two-Screen Live Observability

1. **Multi-Agent Execution Flow (Herdr App)**: Switch to the `novel-gcp` Space in the Herdr sidebar to watch live agent panes (`orchestrator`, `drafter`, `consistency-critic`, `reader-critic`, `chief-editor`), status lights (`working`/`blocked`/`done`), and intervene anytime.
2. **Book Dashboard & Editor Notes (`Novel Studio`, SSE live-reload)**: Keep `novel studio` bound strictly to `127.0.0.1:4567` on the VM (never expose port 4567 publicly) and forward it over SSH:
   ```powershell
   # On GCP VM (persistent via Herdr; swap --book to ./books/<your-book> for real books)
   hc run --bg --outlive-parent --keep --on novel-gcp --name novel-studio --cwd /home/novel/novel-harness -- novel studio --book /home/novel/novel-harness/examples/demo-book --host 127.0.0.1 --port 4567

   # On local Windows host (persistent via Herdr)
   hc run --bg --outlive-parent --keep --name gcp-studio-tunnel -- ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:4567:127.0.0.1:4567 novel-gcp
   ```
   Then open `http://127.0.0.1:4567` in your local browser.

### Cloud Safety Checklist

- Set a GCP Billing Budget Alert (since upgraded accounts switch to pay-as-you-go after credits expire).
- Push `books/` to a private Git repository on a regular schedule so manuscripts never live on a single cloud disk.

## 7. Fallback: Dedicated WSL2 Distro

Only if Docker Desktop OAuth, networking, or I/O ever hits a hard blocker on a given machine, import a clean Linux distro (e.g., `NovelOS`), disable Windows PATH/automount leakage in `/etc/wsl.conf` (`[interop] appendWindowsPath=false`), install the same CLI stack under a clean user, and connect Herdr with:

```powershell
hc machine add --name novel --via "wsl.exe -d NovelOS -e sh -c"
```
