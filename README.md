# Weave (一语织物)

English | [中文](README_CN.md)

> Speak once, eight roles weave the delivery.

Weave is a plugin for DeepSeek Harness: a front desk takes your request, a controller coordinates six specialist roles, you can talk to it at any time, progress is visible in the Loom panel, and your project's conventions and decisions carry over to the next session.

This plugin is based on the runtime-agnostic [Weave specification skill](https://github.com/zycskylove520/weave); if you don't use DSH, use that pure-Markdown version directly.

## What you get

- **Describe the goal, not the task list**: requirements, architecture, coding, testing, review and operations each have a dedicated role working in order.
- **Stay in the loop**: the front desk keeps talking to you and pops up a choice card whenever your input is needed.
- **Traceable work**: key decisions and verification results are recorded, and project conventions persist across sessions.
- **Local or remote projects**: point a project root at a local folder or a remote server.

## Install & enable

Requires DSH >=0.3.0 and Node >=22.19.0.

1. Clone this repo: `git clone https://github.com/zycskylove520/dsh-weave.git`
2. In DSH, open **Settings → Plugins → Add plugin** and select the cloned directory.
3. Once enabled, switch to Weave mode following "How to use" below.

## How to use

1. **Switch to Weave mode first**: start a new session and switch the mode chip from Standard to **「织物模式」 (Weave mode)** — no trigger phrase needed.
2. **State your request and confirm the project root**: just say what you want to build. The front desk pops up a choice card asking which directory to build in (preferring a path you mentioned, otherwise the current session directory). Work starts after you pick one.
3. **Let it coordinate**: the controller assigns work across the roles while the front desk relays progress. When your decision is needed, you'll get a choice card.
4. **Watch the Loom panel**: open it from the session header to see the current stage, three gates, next role and handoffs. Use `⌖` to subscribe/switch project roots and `⟳` to refresh manually.
5. **Pick up where you left off**: in a new Weave-mode session, simply describe the next request — existing project memory is applied automatically.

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

## More

- [Plugin details](docs/DETAIL.md)
- [Runtime-agnostic specification skill](https://github.com/zycskylove520/weave)

## License

MIT
