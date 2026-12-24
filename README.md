# Weave (一语织物)

English | [中文](README_CN.md)

> Speak once, eight roles weave the delivery.

Weave is the **Weave mode** plugin for DeepSeek Harness. Tell it what you want to build: it confirms the project directory with you first, then a front desk hands your request to a controller who coordinates six specialist roles. You can talk to it at any time, follow progress in the Loom panel, and your project's conventions and decisions carry over to the next session.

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
3. **Start a new session** and switch the mode chip to **「织物模式」 (Weave mode)** — no trigger phrase needed.

## How to use

1. **Confirm the project root first**: just state your request. The front desk pops up a choice card asking which directory to build in (preferring a path you mentioned, otherwise the current session directory). Work starts only after you pick one.
2. **State the goal, let it coordinate**: the controller assigns work across the roles while the front desk relays progress. When your decision is needed, you'll get a choice card.
3. **Watch the Loom panel**: open it from the session header to see the current stage, three gates, next role and handoffs. Use `⌖` to subscribe/switch project roots and `⟳` to refresh manually.
4. **Pick up where you left off**: in a new Weave-mode session, simply describe the next request — existing project memory is applied automatically.

## Good fit / not a fit

**Good fit**: non-trivial code projects that benefit from role separation and an auditable process.

**Not a fit**: casual chat, research, or non-code tasks. Every code task — including small changes — follows the full role pipeline for consistent quality.

## More

- [Plugin details](docs/DETAIL.md)
- [Runtime-agnostic specification skill](https://github.com/zycskylove520/weave)

## License

MIT
