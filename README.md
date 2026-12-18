<p align="center">
  <img src="assets/hero.svg" alt="claude-chan workflow" width="100%" />
</p>

<p align="center">
  <em>A self-studying workflow for Claude Code / Claude Desktop — a lean MCP,
  a laziness ladder, an anti-slop design filter, and a kawaii voice on top.</em>
</p>

---

## What this is

`claude-chan` is a personal Claude Code / Claude Desktop workflow, not a
product. It bundles four things that already worked well separately into one
self-contained folder you drop into any project:

- **A meta-skill** that reads your conventions once at session start and can
  re-read on demand (`/study`) — never a full source dump.
- **A minimal-token MCP server** (`server.py`) for reading, writing, and
  running commands without burning context on things you didn't ask for.
- **[ponytail](https://github.com/DietrichGebert/ponytail)** (MIT), embedded,
  for the "does this even need to exist" ladder on every piece of code.
- **[impeccable](https://github.com/pbakaus/impeccable)** (Apache 2.0),
  embedded, so nothing ships with a purple gradient, a glow-pill button, or a
  card inside a card.

All wrapped in one persona — **Claude-chan** — that keeps the tone warm without
ever softening a broken build or a failed patch.

## Architecture

<p align="center">
  <img src="assets/architecture.svg" alt="architecture diagram" width="100%" />
</p>

Session starts → `PROJECT-CONVENTIONS.md` loads (cheap, always) →
`study-workflow` does one `tree()` pass → the MCP answers requests with
batched reads and grep-first search → `ponytail` and `impeccable` shape the
actual output → `Claude-chan` delivers it.

## Why it's built this way

Two numbers drove most of the design decisions here.

<p align="center">
  <img src="assets/chart-code-reduction.svg" alt="code reduction chart" width="100%" />
</p>

<p align="center">
  <img src="assets/chart-tool-calls.svg" alt="tool call comparison chart" width="100%" />
</p>

The first is ponytail's own published number: refusing to over-build cuts
whole classes of "helpful" code that nobody asked for. The second is the
premise behind `server.py`: one `tree()` + one grep + one batched `read()`
beats a dozen sequential file opens, and it's the difference reflected in the
MCP tool descriptions themselves (see [Components](#components) below).

## Components

| Path | What it does |
|---|---|
| `PROJECT-CONVENTIONS.md` | The one file always in context: repo layout, git habits, testing stance, port conventions. |
| `.claude/skills/claude-chan/` | The persona — kawaii wrapper, exact code/commands underneath. |
| `.claude/skills/study-workflow/` | Reads conventions + one `tree()` pass. Invoke `/study` yourself — the session-start hook only injects the conventions file as text, it can't call tools or trigger this skill on its own. |
| `.claude/skills/ponytail/` | Embedded, MIT. The YAGNI-first ladder for any code task. |
| `.claude/skills/impeccable/` | Embedded, Apache 2.0. Full anti-slop design skill with its own commands. |
| `.claude/skills/subagentes-externos/` | Delegates work to external subagents (Hermes / OpenCode: MiniMax, Nemotron, Solar…) and reviews mockups frame by frame. Asks Claude-vs-external before any subagent. Needs `pip install playwright pillow`. |
| `plugins/subagentes-en-vivo/` | Claude Desktop mod: live side panel (`/subagentes`) streaming what each external subagent writes, read from `.subagentes/vivo.json` (written by `lanzar.py`). `install.sh` installs it (user scope) if missing, via the repo's own marketplace; restart Desktop afterwards. |
| `server.py` | The MCP: `tree`, `read`, `grep`, `patch`, `write`, `run` — all capped and batch-first. |
| `hooks/session-start.sh` | Fires `PROJECT-CONVENTIONS.md` into context automatically. |
| `.claude/commands/study.md` | Manual `/study` re-read. |

Skills live under `.claude/skills/` (not a bare `skills/` at repo root) because
that's the directory Claude Code actually scans to list a skill as invocable
via the `Skill` tool — anywhere else and it silently never shows up.

## Install

One-liner, per project — clones (or updates, if already present) `workflow/`
into the current directory, installs the MCP dependency, registers the MCP
server, copies `/study`, and wires the `SessionStart` hook into
`.claude/settings.json` without touching any other settings already there:

```bash
curl -fsSL https://raw.githubusercontent.com/s7lver2/ClaudeChan/main/tools/install.sh | bash
```

Safe to re-run any time — running it again just `git pull`s and leaves
everything else as-is.

`impeccable`'s scripts are Node (`.mjs`) — make sure `node` is on `PATH`.

### Auto-bootstrap (so Claude runs the line above for you)

The one-liner above still has to be triggered by something. Drop this short
block into `~/.claude/CLAUDE.md` (global, once) so Claude checks for
`workflow/` at the start of every project and installs it itself if missing:

````markdown
## ClaudeChan bootstrap
At the start of a session, if this project has no `workflow/` folder, run:
`curl -fsSL https://raw.githubusercontent.com/s7lver2/ClaudeChan/main/tools/install.sh | bash`
Then proceed normally — `study-workflow` picks up from there.
````

## Design philosophy

No fixed palette or layout is baked into this workflow on purpose — see
`PROJECT-CONVENTIONS.md`'s design section. `impeccable` enforces the anti-slop
floor (no gradient text, no side-stripe cards, no glassmorphism-by-default);
what sits on top of that floor is decided per project, not defaulted.

## Credits

- [ponytail](https://github.com/DietrichGebert/ponytail) — MIT, © DietrichGebert and contributors.
- [impeccable](https://github.com/pbakaus/impeccable) — Apache 2.0, © Paul Bakaus and contributors.

Both embedded unmodified under `skills/`, each with its own license notice.