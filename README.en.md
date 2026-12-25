# Weave (一语织物)

[中文](README.md) | English

![DSH](https://img.shields.io/badge/DSH-%3E%3D0.3.0-rc.5-4db6ac?style=flat-square)
![Node](https://img.shields.io/badge/Node-%3E%3D22.19.0-339933?style=flat-square)
![Dependencies](https://img.shields.io/badge/dependencies-DSH%20built--in%20only-2c547e?style=flat-square)
![Spec](https://img.shields.io/badge/spec-Weave%20skill-8b5cf6?style=flat-square)
![License](https://img.shields.io/badge/license-MIT-green?style=flat-square)

> **Speak once, eight roles weave the delivery.**

Weave is a plugin for DeepSeek Harness: a front desk takes your request, a controller coordinates six specialist roles, you can talk to it at any time, progress is visible in the Loom panel, and your project's conventions and decisions carry over to the next session.

This plugin is based on the runtime-agnostic [Weave specification skill](https://github.com/zycskylove520/weave); if you don't use DSH, use that pure-Markdown version directly.

---

## Why Weave

The hard part of delegating engineering work to an agent is rarely typing speed — it is that **conversation, execution and judgment are collapsed into one mind**:

| Common problem | Consequence |
|---|---|
| Chatting with you while editing files | Slow to respond when you need to redirect mid-task |
| Writing code before requirements are settled | Weeks of work undone by a misunderstood goal |
| "Should be fine" with no proof | No real command or output to judge whether to trust it |
| Project conventions live in chat history | Every new session starts from zero; style drifts |
| One agent carries the whole task | No role separation, no independent review |

Weave separates **conversation from execution**, breaks execution into a **handoff-driven role chain with gates**, and **persists conventions as project memory**. The name says it all: **one word** is the front desk taking your request, **weaving** is eight roles working in order, and **the fabric** is the delivered work plus lasting memory.

## Architecture

```mermaid
flowchart TB
    You["You · one request"] --> FD

    subgraph Front["Role 0 · Front Desk"]
        FD["Takes the request · confirms project root via choice card<br/>Relays progress and evidenced conclusions · asks on behalf of backend"]
    end

    subgraph Back["Backend · Controller coordinating six roles"]
        CT["Role 1 · Controller<br/>Dispatches · decides at gates with recorded basis · sole memory writer"]
        subgraph Roles["Six execution roles · ordered by handoff dependencies"]
            P["Product"] --> A["Architect"] --> D["Developer"] --> T["Tester"] --> R["Reviewer"] --> O["Ops"]
        end
        G1["G1 · Acceptance"]
        G2["G2 · Design"]
        G3["G3 · Verification"]
        CT --> P
        O --> CT
        P -.-> G1
        A -.-> G2
        T -.-> G3
        CT -->|decides with basis| G1
        CT -->|decides with basis| G2
    end

    FD -->|async delegation| CT
    CT -->|evidenced results| FD
    FD --> You

    CT --> MEM["Project Memory<br/>conventions · decisions · history"]
    MEM -->|reused next session| FD
    CT -->|writes automatically| PANEL["Loom Panel<br/>stage · gates · next role"]
```

## Core strengths

### Two tiers, eight roles — conversation stays separate

The front desk is your only direct interlocutor: it understands intent, confirms the project root, relays evidenced conclusions and stays responsive, without producing engineering artifacts itself. The backend consists of a controller and six specialists. The controller dispatches, decides and owns memory; the six roles work in dependency order, with conditional parallelism for developer units whose file ownership does not overlap.

### Controller-led decisions with recorded basis

G1 (acceptance criteria), G2 (technical choices) and release go / no-go are decided on your behalf by the controller, with the basis recorded in PRD / ADR / release notes — never asserted verbally. When your own decision is needed, the front desk asks you via a choice card; backend roles never approach you directly.

### Three gates and an evidence chain

G1, G2 and G3 advance in order and cannot be back-filled. Production code requires a failing test and red-light record before implementation, and a claim of completion requires real commands and output. Checks that fail are surfaced, not smoothed over, and a binary close-of-task compliance check runs at the end.

### Handoff-driven, auditable process

Every role has explicit entry criteria, exit criteria and handoff artifacts (PRD, ADR, contract, plan, test report, review findings, release notes, and more). A defective upstream artifact freezes downstream work and sends it back for revision.

### Project memory that survives sessions

Architecture, naming and style habits, commenting and error-handling patterns, interface contracts, data structures, decisions and open questions are persisted in the project's own memory directory under a single controller writer. Next session, just state the next request — no need to re-explain the background, and new code stays consistent with the old.

### Local and remote, same experience

A project root can point to a local folder or a remote server. The workflow, memory and panel behave identically, so switching environments does not mean switching habits.

### Loom panel, progress at a glance

**The panel is maintained by the agent by default**: stage progress, three gates, next role, handoffs, and display details such as title, note and badge are written and refreshed automatically as work proceeds — you never have to fill it in yourself. Open the Loom panel from the session header to watch; click `⌖` to switch subscriptions among already-bound project roots, and `⟳` only as a manual refresh fallback. Chinese and English UI text follows DSH's language setting.

## Install & enable

Requires DSH >=0.3.0-rc.5 and Node >=22.19.0; uses only DSH built-in capabilities, with no third-party plugins.

1. Clone this repo: `git clone https://github.com/zycskylove520/dsh-weave.git`
2. In DSH, open **Settings → Plugins → Add plugin** and select the cloned directory.
3. Once enabled, switch to Weave mode following "How to use" below.

## How to use

1. **Switch to Weave mode first**: start a new session and switch the mode chip from Standard to **「织物模式」 (Weave mode)** — no trigger phrase needed.
2. **State your request and confirm the project root**: just say what you want to build. If the target directory already has `.project_memory/INDEX.md`, or this session already confirmed the same root, it is reused without asking again; otherwise the front desk pops up a choice card asking which directory to build in (preferring a path you mentioned, otherwise the current session directory). Work starts after you pick one.
3. **Let it coordinate**: the controller assigns work across the roles while the front desk relays progress. When requirements need clarification, you'll get a choice card (gates are decided by the controller with recorded basis, not by manual confirmation cards).
4. **Watch the Loom panel**: open it from the session header to see the current stage, three gates, next role and handoffs. **The agent writes and refreshes the panel automatically by default** — no manual entry needed; use `⌖` to switch subscriptions among already-bound project roots and `⟳` only as a manual refresh fallback.
5. **Pick up where you left off**: in a new Weave-mode session, simply describe the next request — existing project memory is applied automatically.

### Three typical scenarios

| Scenario | What happens |
|---|---|
| **Starting fresh** | After confirming the directory via the choice card, work proceeds through requirements → design → implementation → verification → delivery while establishing project memory |
| **Joining an existing project** | If source exists but memory does not, it first reads the codebase and records architecture and coding habits before changing anything; if memory exists, work follows existing conventions |
| **Later iterations** | Existing memory carries over; a new request archives the previous run and starts again from requirements, while project memory stays intact |

## Good fit / not a fit

**Good fit**

- Non-trivial code projects with multi-person or multi-agent collaboration and an auditable process
- Quality-over-speed work: production code, open-source projects, team projects
- Teams that want project conventions and past decisions to persist across sessions
- Projects developed consistently on local machines and remote servers

**Not a fit**

- Casual chat, research, documents or Office work, non-code tasks
- Throwaway scripts or one-off experiments where role separation and record-keeping add overhead

**Two things to know up front**

- **Every code task follows the full role pipeline**, including small changes and incremental features — never skipped for being "too simple", so quality stays consistent.
- **Each new request archives the previous run and starts again from requirements**, while project memory and the confirmed project root stay intact; key decisions are recorded and checks produce real command output before anything is called done.

## FAQ

**Can I change direction mid-task?**
Yes, just say so. The front desk stays online and hands the new context to the controller, which decides whether to adjust the current stage or archive and restart.

**Do I have to watch it the whole time?**
No. After dispatch the front desk ends its turn and remains reachable for new messages; it asks via a choice card whenever your decision is needed instead of guessing.

**Will it remember the project next session?**
Yes. Project memory lives with the project — start a new Weave-mode session and state the next request without repeating the background.

**Do I need to reconfigure after restarting DSH?**
The project-root subscription is volatile, so the panel will prompt you to re-subscribe after a restart. The project's own state, handoffs and memory are unaffected.

## More

- [Plugin details](docs/DETAIL.md)
- [Runtime-agnostic specification skill](https://github.com/zycskylove520/weave)

## License

MIT
