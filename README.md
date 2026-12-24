# dsh-weave

English | [中文](README_CN.md)

> **Weave（一语织物）** — speak once, eight roles weave the delivery.

**This plugin originates from another project: [Weave generic skill](https://github.com/zycskylove520/weave).** That project is pure Markdown, independent of any agent runtime; **if you do not use DSH or want a runtime-agnostic version, use it instead**. This repository is the DeepSeek Harness specialization: engineering discipline exposed as callable tools, a panel, and a multi-agent pipeline.

Brings Weave discipline into DeepSeek Harness: fixed two-tier eight-role model, controller-held gate decisions with recorded basis, stage gates, structured handoff artifacts, project memory, and binary close-of-task gate compliance.

> DSH-specific plugin. Depends only on built-in `@deepseek-ai/*` system packages, no marketplace third-party plugins.

## What it solves

- The main agent both talks to the user and does the work, so it cannot stay responsive
- Code starts before requirements are confirmed
- "Should be fine" claims without real commands and output
- Project conventions lost across sessions
- Complex tasks handled by one agent with no division of labor or review

## Installation

Requires DSH `>=0.4.0-alpha.1` and Node `>=22.19.0` (matching `package.json` `engines`; no backward compatibility with older DSH releases).

1. Clone: `git clone https://github.com/zycskylove520/dsh-weave.git`
2. DSH → Settings → Plugins → Add plugin → select the repository directory.
3. Enable `@local/dsh-weave`, then switch the mode chip in a **new session** from "Standard" to "Weave" (Agent preset `weave`).

The Host base (`weaveRuntime`, hooks, HTTP/SSE) plus the `preset-weave` declaration mount **6 `ec_*` tools** (4 core + 2 panel; all require an explicit `projectRoot`), `/ec` and `systemPrompt.section` only in the Weave preset scope; Standard mode gets none of them. **The single source of truth is `<projectRoot>/.ec-state/state.json`** (remote `@alias:/...` read/write via `ctx.subprocess` ssh, isomorphic with local paths). The host keeps **zero `.ec-state` files on disk**, only a volatile in-memory projection (`Map<projectRoot,{state,display,subscribers,ownerSessionId}>` + bounded ring buffer + `callIds` hook dedupe table), broadcast via hooks and SSE to the panel.

## Three usage scenarios

### 1. First run (empty project)

In a new session switched to "Weave" mode, simply state what you want to build — no trigger phrase. **The first step must pop an `ask_user_question` choice card**: whether to build in `<candidate project root>` (preferring the path mentioned in the user's message, otherwise the current session directory, never the DSH profile directory), before any directory state inspection. Naming a path in the request does not count as confirmation. After the user picks a root, if `<root>/.ec-state/state.json` does not exist yet, call `ec_stage(mode="init-state", projectRoot)` to atomically initialize it (only the host cwd guard applies; no memory binding needed; returns `STATE_EXISTS` without overwriting if present), then `ec_panel_bind` to bind the root (or click `⌖` in the panel). All `ec_*` tools take that confirmed `projectRoot` explicitly; the host writes no `.ec-state` files. Only after binding does the two-part routing branch below apply.

### 2. Joining an existing project

> All three branches below apply **after** the mandatory root confirmation, `init-state` (if needed), and `ec_panel_bind` binding.

- **Code exists, no memory yet**: **no further question — build the memory directly**. The controller dispatches a single承接 agent to read the source in batches and record architecture, naming and habits (each entry with file-path evidence), creating `.project_memory/` (6 duty directories: `architecture`, `conventions`, `api-contracts`, `data-model`, `testing`, `build` + 3 root files `INDEX`/`status`/`open-questions` + `tmp/`; ownership marked by empty `.weave`). No unauthorized code changes.
- **Code and memory both exist**: read `INDEX.md` and follow existing conventions; before core code, use `ec_memory recall` and put hit entry IDs into `.project_memory/tmp/PLAN.md` `constraints` (each parallel unit does its own; mark "无既有约定" when nothing matches).

### 3. Next time

No need to restate background. State the new requirement in a Weave-mode session; read existing memory and continue. Long-term convention changes are written back to the spec layer automatically.

## How it works

**Fixed two-tier eight roles (DSH specialization, no capability splitting / sync fallback)**:

| Layer / Role | Responsibility | Who decides |
|---|---|---|
| Role 0 · **Front Desk** | Talks to the user: understands intent, confirms project root via `ask_user_question` choice card, may show blocking question cards when user intent needs clarification, relays backend questions to the user on their behalf, hands off to Controller, relays evidenced conclusions, stays responsive; uses native DSH async delegation for progress checks, never waits/polls, never shows stage-gate confirmation cards, never writes engineering artifacts or memory | No gates |
| Role 1 · **Controller** | Manages the six execution roles, event-driven aggregation, **acts on behalf of the human for G1/G2/go-no-go decisions with recorded basis**, **sole writer of project memory** (updates memory to latest before replying to Front Desk) | **Controller decides** (basis recorded in PRD/ADR/release notes; `Config.gateAuthority=user` restores DSH human confirmation cards) |
| Roles 2–7 · **Six execution roles** | Product / Architect / Developer / Tester / Reviewer / Ops, strictly ordered by handoff dependency; non-overlapping developer units may run conditionally in parallel (three gates) | G3 self-checked by agent with red test + verification evidence |

**Async interaction uses native DSH capabilities**: `subagent` returns immediately and wakes the parent on completion; Front Desk ends its turn after dispatch and stays reachable; `NO_REPLY` (or host equivalent) for messages needing no speech. No generic capability detection or sync fallback branch. **Backend roles (Controller + six execution roles) never call `ask_user_question` or talk to the user directly**: when they need clarification, they submit a structured `question` to Front Desk, which is the only role that asks the user.

**Close-of-task triad**: gate compliance + two-tier role model + controller memory update registration must all hold; gate compliance is binary (reuses GATE-LOG, no score).

## Agent tools

| Tool | Purpose |
|---|---|
| `ec_stage` | Query stage/gates (`query` includes `stateFileExists`); **initialize state without binding (`init-state`, host cwd guard only, `STATE_EXISTS` if present)**; confirm gates (`confirm-gate`: G1/G2 default controller requires `decisionBasis`; G3 requires `command` + `outputDigest`); next role (`next-role`); new task (`new-task`); TDD red/green (`tdd`/`green`); verification evidence (`verify`); structured PLAN units (`plan`); memory update registration (`memory-updated`); **binary close-of-task compliance (`compliance`, pure computation, no disk write)** |
| `ec_artifact` | Create handoff templates (writes + registers pointer) or validate structure; `path` must be inside `.project_memory/tmp/`, otherwise `ARTIFACT_OUTSIDE_TMP` |
| `ec_memory` | `.project_memory/` init (6 duty directories + 3 root files + `tmp/`), spec writes (five-part entries + soft quality warnings), `query`, `recall`, `audit` (quality score ≥60), `patch`. **Controller is the sole memory writer; every task completion must refresh memory to latest and register via `ec_stage(mode="memory-updated")` (audit hint, not mechanical block; initial bootstrap is owned by a single承接 agent and verified by Controller)** |
| `ec_gate_metrics` | GATE-LOG record/list (`.project_memory/tmp/GATE-LOG.md`, one JSON line per entry, six fields: date/stage/gate/outcome `拦住|通过|绕过`/missing/disposition), plus `action="compliance"` binary check |
| `ec_panel_bind` | Bind project root and load `<projectRoot>/.ec-state/state.json` snapshot into host memory for broadcast; `STATE_MISSING` creates no host file; writes are hard-rejected with `PANEL_NOT_BOUND` before binding |
| `ec_panel_update` | Publish display-only whitelist `{title?,note?,badge?}`; never reads/writes `state.json`, never triggers hook refresh |

There is also an `/ec` command (`status` / `next` / `new-task` / `tdd` / `green` / `verify` / `plan` / `gate` / `go-no-go` / `memory-updated` / `compliance` / `metrics` / `memory`). **Confirm the project root first; if `state.json` is missing call `ec_stage(mode="init-state", projectRoot)`, then `ec_panel_bind(projectRoot)` or `⌖` in the panel**; state lives only in `<projectRoot>/.ec-state/state.json`, with zero host `.ec-state` files. The panel subscribes by `sessionId` to `GET /api/weave/stream?session=<sid>`: the first `snapshot` frame renders that session's subscribed card list (usually 1, can be multiple), followed by incremental `state` (carrying a complete `card` with derived fields), `display`, and `subscribed` events broadcast by dual hooks via microtask async + `callId`/digest double idempotency. On disconnect, browser `EventSource` automatically carries `Last-Event-ID` for session-scoped replay / expired full resync, and `onopen` rebuilds subscriptions via `action:'set'`. `⌖` subscribes/unsubscribes roots (paste `@alias:/...` or pick a `GET /workspace` candidate); `⟳` is only a manual snapshot re-pull fallback; the panel never actively reads `state.json`. With default `gateAuthority='controller'`, no human confirmation card is shown (only controller decision status).

## Configuration

- **Project paths are text labels**: local absolute paths or remote `@alias:/path`, with state and memory under `<projectRoot>/.ec-state/state.json` and `<projectRoot>/.project_memory/`. All 6 tools and HTTP routes require an explicit `projectRoot`; roots inside the host cwd/profile are hard-rejected with `HOST_CWD_WRITE_BLOCKED` (never fall back to cwd); missing/empty/malformed remote labels return `INVALID_INPUT`. Error semantics: `STATE_MISSING` (`ec_panel_bind` missing file, creates nothing), `STATE_EXISTS` (`init-state` already present, no overwrite), `PANEL_NOT_BOUND` (host memory unbound, writes do zero file I/O; read/pure-computation endpoints and `init-state` excepted).
- **Gate rules & parallel threshold**: Config `gates`, `thresholds.minFilesForParallel` (default 2), `gateAuthority` (default `'controller'`, optional `'user'` for DSH human confirmation cards).
- **Bilingual UI**: panel/copy uses DSH system locale; switching language in Settings takes effect immediately.

## Scope

**Good for**: sized or multi-agent collaborative code projects needing auditable process and quality over speed; production, open-source, team projects.

**Not for**: chitchat, lookups, non-code tasks.

**All code tasks (including small changes and incremental features) must go through the six execution roles in order**, never skipping roles for "small"/"quick" reasons. On a **new requirement**, call `ec_stage(mode=new-task)` to archive and reset first, then restart from Product; project memory and confirmed root remain unchanged.

**Mechanical gates & audit**: ① writes pass `HOST_CWD_WRITE_BLOCKED` → `PANEL_NOT_BOUND` in order: with no in-memory binding for `projectRoot`, write endpoints (`ec_stage` write modes except `init-state`, `ec_artifact(create)`, `ec_memory` write actions, `ec_gate_metrics(record)`, `ec_panel_update`, `/action` write branches) hard-reject with `PANEL_NOT_BOUND`; `init-state` only passes the host cwd guard; `compliance`, `ec_artifact(validate)`, `list`/`recall`/`audit` are read-only/pure-computation and do not write disk or require binding. After a successful write, `tools/post-execute` (primary) + `tools/result` (fallback) re-read project `state.json` via microtask async and broadcast via `callId` + digest double idempotency; after restart, unbound state is covered by the "prompt rebind red line + `PANEL_NOT_BOUND`" double fallback. ② G3 unconditionally requires TDD red (`ec_stage mode=tdd`) + verification evidence (`ec_stage mode=verify`), otherwise `TDD_RED_MISSING`/`VERIFY_MISSING` blocks. ③ Gate promotion requires all handoff artifacts and recorded `decisionBasis`. ④ Close-of-task compliance is binary (`ec_stage mode=compliance`) checking GATE-LOG coverage, basis pointers, block closure, and the close-of-task triad. ⑤ Memory writer registration is an audit hint, not a mechanical gate. Every prompt injects the anti-rationalization red lines (including "front desk does it quickly", "controller said approved").

## Known limitations

- Gates are tool-layer mechanical gates plus prompt discipline, not a tool-call interceptor; agents must still honor tool results.
- **CT-U04 (known limitation / to re-verify)**: capturing browser `EventSource` request headers and auto-reconnect in Network is blocked by the DSH GUI 401 Cookie authentication fence and absence of `--remote-debugging-port`; same-origin fence (same-origin 200 / cross-origin 403) and `Last-Event-ID` replay / expired resync sub-items are verified closed.
- **CT-U05 (known limitation / to re-verify)**: live `/workspace?session=<sid>` session UUID ↔ workspace mapping is likewise blocked by 401; `workspaceRegistry.list()` contract and `sessionIds` candidate-root matching semantics are verified closed.
- Memory projection and subscriptions are entirely volatile; after host restart re-subscribe with `⌖` / `ec_panel_bind`; project `state.json` is the sole persistent source of truth.

## Documentation

- `docs/CONTRACT.md`: contract overview (6 tools, HTTP/SSE, memory projection, hook broadcast, error codes, client contract; field-level signatures follow the source)
- `docs/ADR-PARALLEL.md`: conditional parallel developer-unit design
- `docs/PRD.md`: requirements baseline and acceptance criteria
- `docs/DETAIL.md`: plugin details (settings page display)
- `skill/SKILL.md`: embedded DSH-specific skill (`weave-dsh`, fully self-contained, no external skill dependency)
- [中文 README](README_CN.md)

## Directory layout

```
dsh-weave/
├── src/host/       # host half (index.js, gate service, rules, tools, command, memory/remote backend)
├── src/client/     # client half (index.js, exports './client')
├── skill/          # embedded DSH specialization (SKILL.md + core / roles / workflows / topics / languages)
├── docs/           # CONTRACT / PRD / ADR-PARALLEL / DETAIL
├── locale/         # zh/en bilingual strings
└── tests/          # node:test suites + boundary matrix + snake-demo fixture
```

## Development

```bash
npm run check                   # syntax check (package.json check list, node >=22.19.0)
node --test tests/*.test.js     # unit tests (node:test, zero external dependencies)
```

Run `npm run check` and `npm test` to verify the current checkout (zero external dependencies, all `ec_*` tools registered in the `weave` preset scope, zero host cwd `.ec-state` files). Version and baseline counts follow `package.json` and the live test run.

## License

MIT
