# 编排：织物模式入口（两段式，零口令）

> 适用：新会话从「标准模式」切换到「织物模式」（Agent preset `weave`）之后。本文件是 `SKILL.md` §五 的操作序列，无需任何触发口令。

## 第一段 · 确认项目根（强制前置，不可绕过）

1. 读取候选项目根（**不是 DSH profile 目录**，也不是宿主进程工作目录的插件目录）：优先取用户消息里提到的路径，否则取当前会话目录。
2. **必须调用 DSH 自带 `ask_user_question` 弹出选项框**确认项目根，禁止只回一句纯文本等用户打字。问题「是否在 `<候选项目根>` 进行工程构建？」，选项至少含「是，在 `<候选项目根>`」（推荐）、「换一个项目根」、「取消」；用户点选确认后才算确认。
3. **用户确认前不得写任何文件**；确认后若 `<projectRoot>/.ec-state/state.json` 不存在，先调 `ec_stage(mode="init-state", projectRoot)` 原子写初始状态（只过 `HOST_CWD_WRITE_BLOCKED`、不依赖内存绑定、不写宿主文件；已存在返回 `STATE_EXISTS` 不覆盖），再调 `ec_panel_bind(projectRoot, sessionId)`（若已知当前会话 id 一并传入；不传时面板首次打开会自动订阅已绑定根，也可在面板点 `⌖` 订阅）装内存投影 + hook 广播 + SSE 推送，**并立即调 `ec_panel_update` 发布初始标题与备注**。
4. **织造面板由 agent 主动维护**：前台在绑定后与转述结论时、主控在接单派发 / G1·G2·G3 拍板 / 交接物推进 / 交付完成等关键节点，都须主动调 `ec_panel_update` 发布简洁 `title`/`note`/`badge`，让使用者无需手动填写即可看到实时进度。
5. 项目根支持本机绝对路径与远端 `@别名:/路径` 标签；落在宿主 profile/进程工作目录内返回 `HOST_CWD_WRITE_BLOCKED`，路径 containment 按宿主 fs 语义校验（见 `topics/security.md`）。

## 第二段 · 按目录实际状态三分支（仅在项目根确认后）

| 状态 | 动作 |
|---|---|
| 已有项目代码（存在源码/项目文件），尚无 `.project_memory/` | **不再询问，直接建库**（按 `init-project-memory.md` 五步） |
| 目录为空（无任何项目文件） | 才问用户想做什么，再进入需求循环 |
| 已有 `.project_memory/` | 才问用户继续上轮、开新需求还是重建 |

**误判防护**：判定"已有代码"看是否存在真实源码/项目文件；不要因为源码注释、README 里提到 ADR/PRD/流程字眼就误判成"走过流程"而停下来问用户。

## 建库与汇合

建库五步见 `init-project-memory.md`（init → 通读源码 → tmp/PLAN.md 覆盖映射 → 五件套落盘 → `ec_memory audit` ≥60）；建库完成后由主控核验并登记 `memory-updated`，再汇入需求循环（`feature.md` 第 1 步）。建库不是终点，不在此处停下。
