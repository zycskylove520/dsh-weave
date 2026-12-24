# PRD · 一语织物（Weave）· DSH 工程流程（需求基线）

> 产品交接物。**当前架构基线**：两层八角色（前台 → 主控 + 六执行岗）、主控代行拍板并落盘依据、DSH 原生异步、主控唯一记忆写者、收尾门合规硬判定、宿主零 `.ec-state` 落盘内存投影 + hook 广播 + 面板 SSE 订阅。
> 权威实现以源码与 `../README.md` / `CONTRACT.md` 为准；本文件只陈述需求与验收标准，不含历史过程记录。
> **最低版本**：DSH `>=0.3.0`、Node `>=22.19.0`（与 `package.json` `engines` 一致）。

## 1. 目标

把 [一语织物（Weave）通用 skill](https://github.com/zycskylove520/weave) 的工程纪律落地为 DSH 特化插件，让主 agent 能始终与用户对话、不被工程执行阻塞，同时保证门、证据、记忆与收尾可审计。

## 2. 用户故事

- 作为用户，我全程只与**前台**对话；前台把工作交给**主控**，我随时可以插话、改需求、问进度，不会被正在跑的任务卡住。
- 作为用户，我不必逐个拍板 G1/G2/go-no-go；由**主控**代行拍板，但必须把拍板依据落盘可查（可选 `gateAuthority=user` 切回人工确认卡）。
- 作为维护者，我要求每次任务完成后**工程记忆目录维持最新**，且收尾有二元门合规判定，防止"没过门就宣称完成"。
- 作为 DSH 用户，我要求远程 SSH/ADB 工程与本地工程同构，面板按 `sessionId` 订阅 SSE 显示真实工程进度、中英文案始终反映真实状态；重启后宿主无遗留绑定，写口以 `PANEL_NOT_BOUND` 硬拒并提示重绑定。

## 3. 范围

- **固定两层八角色**：前台（第 0 岗）→ 后台（主控第 1 岗 + product/architect/developer/tester/reviewer/ops 六执行岗）。DSH 天生支持多 agent 与异步委派，**不做能力分流、不做同步降级**。
- **前台边界**：只听懂需求、首轮用 `ask_user_question` 弹窗选项**仅确认项目根**（用户点选确认后若缺 `state.json` 先 `ec_stage(mode="init-state", projectRoot)`，再 `ec_panel_bind` 绑定或面板 `⌖` 订阅）、必要时弹阻塞提问卡片确认用户意图并代后台把结构化问题提交给用户、交主控、转述有证据的结论、随时回复；异步问进度（先回一句、异步问询、事件唤醒）；不读改项目文件、不写交接物与记忆、不跑命令/验证/搜索、不弹阶段门/人工确认卡、不等待/轮询、不越过主控直接派活、**不在派活单中预先写死功能范围或替产品岗定义需求**。
- **需求澄清闭环**：用户模糊需求原话交主控 → 主控派产品岗 → 产品岗自主判断需向用户核对的问题（数量、内容、轮次由产品岗决定，不预设固定数量）→ 以结构化 `question` 经主控原样转前台 → 前台弹窗询问并把答复原样回传产品岗；仍不清晰可继续多轮往返，直到需求收敛为可判定验收标准才落 PRD 并送主控拍板 G1。主控不得拦截或代答，后台不得直接向用户提问。
- **后台边界**：主控与六执行岗一律禁止直接向用户提问或弹阻塞提问卡片；如需确认，必须把结构化 `question` 提交前台代为弹窗提问，拿到答复后再继续。主控必须通过 `subagent` 逐岗派发六执行岗，不保留任何单线程降级；发布拍板统一走 `ec_stage(mode="go-no-go", decision, decisionBasis)`，禁止手改 `state.json`。
- **记忆目录**：唯一为 `<项目根>/.project_memory/`，由空文件 `.weave` 标记所有权；无标记目录由本插件自动认领并补写标记，零降级目录；`ec_artifact` 创建 `tmp/` 时同步打标记。
- **Timeline 协同**：DSH 官方可选插件 Timeline 开启时，织物模式主动维护共享任务树（`timeline_tree` / `timeline_tasks` / `timeline_pull`），派活单带 `Timeline: tree=<id>; tasks=<ids>`，六执行岗与 G1/G2/G3 映射到任务节点；`state.plan` 与织造面板分别承担机械并行/合规判据与工程状态视图，三者并存互不替代。
- **收尾硬门**：收尾三项硬判据之外，`state.plan` 存在未标 `done` 单元时 `compliance` 机械不通过。
- **主控三权**：管理六执行岗（岗位间保序、研发岗内条件并行）；完全代行 G1/G2/go-no-go 拍板并落盘 `decisionBasis`；唯一记忆写者（收集全部汇报后先更新记忆目录再向前台汇报，并登记 `memory-updated`）。
- **工程纪律**：G3 机械要求 TDD 红灯 + 验证证据；交接物落 `.project_memory/tmp/` 并登记指针；PLAN 单元同步进 `state.plan`；建库五件套 + `audit qualityScore ≥ 60`；写码前 `recall` 检索套用。
- **收尾门合规硬判定**：复用 `.project_memory/tmp/GATE-LOG.md` 六字段，二元核验门覆盖、依据/证据指针、拦住闭合与收尾三项硬判据（门合规 + 两层角色模型 + 主控已更新记忆）。
- **状态与投影**：唯一真相源 `<projectRoot>/.ec-state/state.json`（远端经 `ctx.subprocess` ssh），宿主侧零 `.ec-state` 落盘；内存投影 `Map<projectRoot,{state,display,subscribers,ownerSessionId}>` + 有界 ring buffer（事件带 `session`）+ `callIds` hook 去重表；写口前置门 `HOST_CWD_WRITE_BLOCKED` → `PANEL_NOT_BOUND`，`ec_stage(mode="init-state")` 例外仅过宿主 cwd 守卫以解除新工程死锁（已存在 `STATE_EXISTS` 不覆盖），`ec_panel_bind` 缺文件 `STATE_MISSING` 且不创建文件；6 个工具（4 核心 + 2 面板）均须显式 `projectRoot`。写口成功后由 `tools/post-execute` + `tools/result` 微任务异步重读并按 callId + digest 双重幂等广播；面板按 `sessionId` 订阅 SSE（含 `Last-Event-ID` 会话作用域过滤与断线订阅重建）并渲染多张任务卡，`⌖` 订阅/取消订阅、`⟳` 兜底重拉快照。**`ec_panel_bind` 从 `exec.agent.session.id` 自动取当前会话 id 并只订阅发起绑定的会话，其他会话不自动订阅、不得串台**；前台与主控在绑定后及阶段门、交接物、交付等关键节点主动调 `ec_panel_update` 发布 `title`/`note`/`badge`，面板默认由 agent 维护。

## 4. 非目标

- 不做通用 agent 能力检测、同步委派降级与跨软件适配（那是通用 skill 的职责）。
- 不做工具调用级内核拦截器（门是工具层机械闸门 + 会话头纪律）。
- 不重实现 DSH 已有的 tools / subagent / slots / subprocess。

## 5. 验收标准（可判定）

| 编号 | 验收标准 | 判定方式 |
|---|---|---|
| AC1 | 两层八角色固定，无能力分流字段 | `initialState.roleModel==='two-tier'`、`gateAuthority==='controller'`；`tests/two-tier.test.js` 全绿 |
| AC2 | 前台只交主控、随时对话、异步问进度、静默轮次 | `promptSection` 每轮注入对应协议；`roles/front-desk` 概念与 `client.js` 层级展示 |
| AC3 | G1/G2/go-no-go 由主控拍板并落盘依据 | 缺 `decisionBasis` 返回 `NO_DECISION_BASIS`；拍板后 `confirmedBy==='controller'` 且依据落 `state.decisionBasis` |
| AC4 | 主控唯一记忆写者（审计提示 + 登记） | `ec_stage(mode='memory-updated')` / `/ec memory-updated` 落 `memoryUpdatedByController=true`；`ec_memory` 不机械拦截 |
| AC5 | 收尾门合规二元判定 | `ec_stage(mode='compliance')`、`ec_gate_metrics(action='compliance')`、`/ec compliance` 三入口一致；缺行/绕过/拦住未闭合/未登记记忆均判不通过 |
| AC6 | G3 机械硬门 | 无 TDD 红灯报 `TDD_RED_MISSING`，无验证证据报 `VERIFY_MISSING`，否则 `confirmG3` 放行 |
| AC7 | `STATE_VERSION=1` 无兼容 | 版本不是 1 报 `STORAGE_UNAVAILABLE`；不迁移旧状态 |
| AC8 | 本地 / 远程同构 + 中英双语 | 远端标签 `@别名:/路径` 与本机路径同构；`locale/zh.json`、`en.json` 展平后与 `src/client/index.js` 内联 DICT 逐键一致 |
| AC9 | 全量测试与语法检查 | `package.json` `check` 清单全过；`node --test tests/*.test.js` 全绿 |

## 6. 开放问题

无阻塞项。可选 `gateAuthority=user` 作为 DSH 人工确认卡兼容开关，默认关闭（主控拍板）。
