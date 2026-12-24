---
name: weave-dsh
description: "一语织物（Weave）· DSH 织物模式专用分层代码工程规范与工程记忆（随插件内嵌的规范文档；运行时纪律由 @local/dsh-weave/preset 的 systemPrompt.section 注入，无需任何触发口令）：固定两层八角色（前台 → 主控 + 六执行岗），前台首轮弹窗确认项目根、必要时弹阻塞提问卡片并代后台提问、只把工作交主控并随时与你对话，主控代行 G1/G2/go-no-go 拍板并落盘依据、作为唯一记忆写者并登记记忆更新，收尾做门合规二元硬判定；通过 6 个工具（ec_stage / ec_artifact / ec_memory / ec_gate_metrics / ec_panel_bind / ec_panel_update）与 /ec 命令落实。正文按导航按需读取，不随本文件全部加载。"
---

# DSH 工程规范（weave-dsh · 织物模式）

本 skill 随 `@local/dsh-weave` 插件内嵌，**完全自包含、不依赖任何外部 skill**。6 个宿主工具（`ec_stage` / `ec_artifact` / `ec_memory` / `ec_gate_metrics` 四个核心 + `ec_panel_bind` / `ec_panel_update` 两个面板）与 `/ec` 命令落实全部规范，全部显式传 `projectRoot`；状态唯一真相源为 `<项目根>/.ec-state/state.json`，宿主侧零 `.ec-state` 落盘，只维护易失内存投影并由双 hook 微任务异步 + `callId`/digest 双重幂等广播经 SSE 推给面板。写口守卫 `HOST_CWD_WRITE_BLOCKED` → `PANEL_NOT_BOUND` 强制「先确认项目根 → `ec_stage(mode="init-state")` 初始化（若缺 `state.json`）→ `ec_panel_bind` 绑定 → 其余写口」。

> 唯一入口：**织物模式**（Agent preset `weave`）。新会话从「标准模式」切到「织物模式」后自动生效，无需任何触发口令；按 `workflows/weave-mode-entry.md` 进入。

---

## 一、先判断是不是代码任务

- **代码任务**（适用）：写/改/删/调试/重构/审查代码，涉及源码、构建、依赖、测试、仓库操作。
- **非代码任务**（跳过）：闲聊、查资料、写文档/Office、纯问答。

## 二、导航（按需读取）

| 层 | 目录 | 何时读 |
|---|---|---|
| 核心规范 | `core/` | 进入对应工程阶段时：`gates.md` / `memory.md` / `artifacts.md` / `evidence.md` / `red-lines.md` / `commands.md` |
| 角色约束 | `roles/` | 八角色各一篇，文件名即角色：`front-desk.md` / `controller.md` / `product.md` / `architect.md` / `developer.md` / `tester.md` / `reviewer.md` / `ops.md` |
| 编排流程 | `workflows/` | 具体任务类型：`weave-mode-entry.md` / `front-controller-mode.md` / `feature.md` / `bugfix.md` / `refactor.md` / `investigate.md` / `init-project-memory.md` / `parallel.md` |
| 横切专题 | `topics/` | 涉及安全/性能/并发/API设计/重构时叠加 |
| 语言规范 | `languages/` | **识别到项目主语言后、写任何代码前必读对应一篇** |

> 所有路径相对本 skill 目录（即包含本 `SKILL.md` 的目录）。

### 2.1 两层八角色 × 阶段 × 交接物视图

**固定两层八角色（DSH 特化，不做能力分流、不做同步降级）**：第 0 岗**前台**（与你对话的总前台）→ 第 1 岗**主控** + 第 2–7 岗**六执行岗**（合称后台）。

| 角色 | 对应阶段 | 进入条件（硬门） | 交接物 | 准出 / 拍板 | 规范文件 |
|---|---|---|---|---|---|
| **0 · 前台（总前台）** | 接单 / 交主控 / 转述 / 随时对话（贯穿全程） | 收到用户消息或主控汇报/提问；**不持有任何门** | 交给主控的自包含需求单、给用户的一句话进度与结论；**不产出任何工程产物或记忆文件** | 每条消息一两步内回应；分派完即结束本轮、不等不轮询；异步问进度；静默轮次输出 `NO_REPLY`；收尾追问下一需求 + 是否需要调整修正并停下 | `roles/front-desk.md`、`workflows/front-controller-mode.md` |
| **1 · 主控（调度 / 拍板 / 记忆）** | 管理六执行岗 / 代行拍板 / 汇总记忆 / 汇报前台（贯穿全程） | 收到前台需求单；**不亲自执行六执行岗的工程实现** | 派活单、落盘拍板依据（`decisionBasis`）、更新至最新的工程记忆目录、给前台的汇报（路径指针 + 证据摘要） | **完全代人行拍板 G1/G2/go-no-go**（依据落 PRD/ADR/发布记录）；**唯一记忆写者**，收集全部汇报后先更新记忆并登记 `memory-updated`、再向前台汇报 | `roles/controller.md`、`workflows/front-controller-mode.md` |
| 2 · 产品 | 需求澄清 | 已拿到需求输入 | `PRD.md`（目标/用户故事/优先级/开放问题/可判定验收标准） | 主控拍板验收标准 → G1（落盘依据） | `roles/product.md`、`core/artifacts.md` |
| 3 · 架构 | 方案设计 | **G1 过**：PRD 存在、主控拍板依据落盘 | `ADR.md` + `CONTRACT.md` + 双草图 | 主控拍板技术选型 → G2（落盘依据） | `roles/architect.md`、`topics/api-design.md` |
| 4 · 研发 | 编码实现 | **G2 过**：ADR + 契约落盘、选型已拍板 | 可编译小步提交 + `PLAN.md`（并经 `ec_stage(mode=plan)` 同步 `state.plan`）+ TDD 红灯（`ec_stage(mode=tdd)`，无例外）+ `VERIFY-LOG.md` 窄检证据 | **G3 三合一自检**（编译/窄检 + TDD 红灯 + 验证证据）；`ec_stage(mode=tdd/green/verify)` 机械落点 | `roles/developer.md`、`core/evidence.md`、`languages/*` |
| 5 · 测试 | 测试 + 验证 | **G3 过** | 测试代码 + 覆盖率/边界异常报告 + 绿灯输出落 `VERIFY-LOG.md`；多模块联调记录 | 全绿且证据分级齐全 → 可评审；独立核验由非写码 agent 执行 | `roles/tester.md`、`core/evidence.md` |
| 6 · 评审 | 评审自审 | 测试全绿、证据齐全 | `BRIEF.md` + `FINDINGS.md`（id/严重度/文件:行/问题/修法/状态） | `VERDICT: APPROVE` 且 4 轮封顶；争议由主控定 | `roles/reviewer.md`、`core/artifacts.md` |
| 7 · 运维 | 交付 + 发布/上线后 | 评审 APPROVE、PR/合并说明齐 | PR/合并说明 → `RELEASE.md`（发布清单/回滚预案/观察项） | **主控拍板 go/no-go**（部署前检查门全真，依据落盘） | `roles/ops.md`、`core/gates.md` |

**纪律（双向硬门）**：第 2–7 岗同时有进入条件与准出条件，不满足就停在本岗，不带病推进；上游交接物有缺陷 → 冻结下游、退回上游修订。G1/G2/go-no-go 默认由主控完全代人行拍板并落盘依据（Config `gateAuthority=user` 可切回 DSH 人工确认卡）。

### 2.2 多 agent 与条件并行

六执行岗按交接物依赖严格保序（形态 A）；仅研发岗内部满足三道门（能力/任务形状/收益）时可条件并行（形态 B，见 `workflows/parallel.md`）。DSH 原生支持多 agent 与异步委派，**不做能力分流、不做单 agent 降级、不做同步降级**；主控必须通过 `subagent` 逐岗派发六执行岗，不得亲自写六岗交接物或业务代码。

## 三、主流程（一句话骨架）

```
第 0 岗前台接单/确认项目根（缺 state.json 先 ec_stage(mode="init-state")，再 ec_panel_bind 绑定或面板 ⌖ 订阅）/交主控（分派完即结束本轮，随时对话）
  → 第 1 岗主控派发六执行岗：需求澄清 → 现状勘察 → 方案设计 → 编码实现 → 自测验证 →（联调）→（验收）→ 评审自查 → 交付说明 → 发布与上线后观察（主控拍板 go/no-go）
  → 主控刷新工程记忆目录至最新并调 ec_stage(mode="memory-updated") 登记 → 核验收尾门合规（ec_stage(mode="compliance")）
  → 主控向前台汇报（路径指针 + 证据摘要）→ 前台转述给用户 / 追问下一需求
```

## 四、P0 铁律（常驻 · 不可触碰）

1. 写码前必读对应语言规范（`languages/`）——不凭记忆写。
2. 改完必验证：跑真实命令、贴真实输出；**先调 `ec_stage(mode="verify", command, outputDigest)` 落证据**，宣称完成前必须有本次证据。
3. 公开 API 必有注释（分层注释规范见 `languages/` 对应篇）。
4. 证据分级：实测/推断/猜测；不编造接口、库、文档、测试结果。
5. 一次一件事；失败两次攻前提（见 `workflows/investigate.md`）。
6. 安全默认：输入不可信、最小权限、敏感信息不硬编码；路径 containment 按宿主 fs 语义校验（见 `topics/security.md`）。
7. 破坏性操作先确认目标路径。
8. 能力诚实：hook 才能强制的规则本 skill 只能写成纪律；无工具时如实降级说明。
9. **阶段门硬约束**：G1 未过禁止写实现代码，G2 未过禁止开工，G3 未过禁止测试与送审；门序 G1→G2→G3 禁止倒序；**G1/G2/go-no-go 由主控完全代人行拍板并落盘依据（`decisionBasis`），不得口头自报**；G3 由 agent 凭红灯 + 验证证据自检放行。`ec_stage` 机械核验交接物、依据与证据。
10. **TDD 硬前置（无例外）**：写任何生产/业务代码（含行为保持型重构）前，先写失败测试、看到它真的失败并调 `ec_stage(mode="tdd", failingTest, outputDigest)` 记红灯，才写实现；改完调 `mode="green"`。G3 机械要求 `tdd.redRecorded=true`，不存在「基线绿免红灯」路径。
11. **证据先于断言**：宣称完成前必须真实跑命令并落证据；"应该能过/上次跑过/agent 说成功/我有信心"都不算。
12. **两层边界硬约束**：前台只把工作交主控、随时与用户对话，首轮用 `ask_user_question` 弹窗选项确认项目根、**必要时允许弹阻塞提问卡片确认用户意图并代后台提问**，不读改项目文件、不写交接物与记忆、不跑命令/验证、不弹阶段门/人工确认卡、不等待轮询、不越过主控直接派活；后台（主控与六执行岗）**一律禁止直接向用户提问或弹窗**，需问用户时把结构化 `question` 提交前台代提；用 DSH 原生异步委派（立即返回 + 完成通知自动唤醒），异步问进度，静默轮次输出 `NO_REPLY`。
13. **绑定优先、`init-state` 死锁解除与错误语义**：先确认项目根 → 若 `<root>/.ec-state/state.json` 缺失则先 `ec_stage(mode="init-state", projectRoot)` 原子创建初始状态 → `ec_panel_bind(projectRoot)` 绑定（面板 `⌖` 仅可在已绑定根间订阅/取消订阅，不可绑定新根）→ 宿主内存投影 + hook 广播 → SSE 推送。`init-state` 仅过 `HOST_CWD_WRITE_BLOCKED`、不依赖内存绑定、不创建宿主文件，已存在返回 `STATE_EXISTS` 不覆盖；`ec_panel_bind` 缺文件返回 `STATE_MISSING` 且不创建任何文件；宿主 cwd/profile 路径一律 `HOST_CWD_WRITE_BLOCKED`；其余写口在宿主内存无绑定时硬拒 `PANEL_NOT_BOUND` 且不写任何文件（只读/纯计算口 `query`/`next-role`/`compliance`/`validate`/`list`/`recall`/`audit` 不受此限，`compliance` 与 `validate` 为纯读/纯计算不写盘）。重启后由「织物模式首轮入口 + `PANEL_NOT_BOUND`」双重兜底，须重新绑定，无需任何触发口令。
14. **每次任务完成后更新工程记忆 + 收尾门合规**：主控是唯一记忆写者，收集全部汇报后先更新 `.project_memory/` 至最新、调 `ec_stage(mode="memory-updated")` 登记，再做 `ec_stage(mode="compliance")` 二元判定；收尾三项硬判据（门合规 + 两层角色模型 + 主控已更新记忆）全真才可宣称完成。项目根确认前"不得写任何文件"的红线优先。

### 4.1 反合理化红线（出现即视为违规，停下按正规流程走）

1. "这个太简单/是小改动，不用走流程" → 可裁剪交接物，**不可跳过门**
2. "先看下代码再决定从哪步起" → 先按路由定起点，再探索
3. "先写实现，回头补测试" → 没有例外，含行为保持型重构；G3 机械要求先落 TDD 红灯
4. "测试之前跑过了" → 证据只在本次运行有效，重跑并落新证据
5. "子 agent 说完成了" → 独立核验 diff 与真实输出
6. "计划口头说一下就行" → 必须落 `PLAN.md` 并调 `ec_stage(mode=plan)` 同步 `state.plan`
7. "我很有信心，所以算验证过了" → 跑命令、贴输出、落证据
8. "前台顺手做了算了" → 违反两层边界，必须交主控
9. "主控说拍板了" → 必须落盘 `decisionBasis` 依据指针，无依据不得放行下游

## 五、工程记忆主线（织物模式入口）

织物模式首轮直说需求即按 `workflows/weave-mode-entry.md` 与 `workflows/init-project-memory.md` 执行：已有记忆或本会话已确认过同一根时免确认，否则首轮仅用弹窗确认项目根，确认前不写任何文件；确认后若缺 `state.json` 先 `ec_stage(mode="init-state", projectRoot)` 原子创建，再 `ec_panel_bind(projectRoot)`（面板 `⌖` 仅可在已绑定根间订阅/取消订阅，不可绑定新根）解除新工程死锁；绑定后宿主内存投影生效、写口广播经 SSE 推送，有代码无记忆直接建库（init→通读源码→五件套落盘→`ec_memory audit` ≥60），空目录直接交产品岗主导需求澄清，已有记忆按用户意图接单。

**每次任务完成后必更新工程记忆目录**（P0 第 14 条）：主控刷新 `status.md`、核对 `INDEX.md` 指针、规范/决策变化写回职责目录并标日期带证据、问题进 `open-questions.md`；无规范变更也不跳过。建库初始落盘由单一承接 agent 独占、主控核验。

## 六、需求循环（收尾铁律）

每完成一个需求，走完本次适用流程（含收尾门合规硬判定与记忆更新）后**必须问**："接下来还有什么需求？"以及"当前代码有没有问题需要调整修正？"——两件都点到，然后**停下等回复**。由前台追问；若用户提的是新需求，先调 `ec_stage(mode="new-task")` 归档旧状态并重置，不复用上一需求的门状态。

## 七、完成检查

- [ ] 项目根已向用户确认并经「`init-state`（如需）→ `ec_panel_bind`」绑定（面板 `⌖` 仅可在已绑定根间订阅/取消订阅，不可绑定新根），确认前未写任何文件；未绑定写口已被 `PANEL_NOT_BOUND` 机械拦住、宿主 cwd/profile 已被 `HOST_CWD_WRITE_BLOCKED` 拦住？
- [ ] 门合规硬判定通过：`GATE-LOG.md` 对适用门各有「通过」行且无「绕过」、主控拍板依据与 G3 证据指针齐全、凡「拦住」行已闭合（`ec_stage(mode="compliance")`）？
- [ ] 收尾三项硬判据全真：门合规 + 两层角色模型 + 主控已调 `ec_stage(mode="memory-updated")` 登记？
- [ ] 写码前读了对应语言规范？TDD 红灯在前？证据先于断言、落 `VERIFY-LOG.md`？
- [ ] 公开 API 有注释、函数体逻辑注释克制？安全/依赖/不可逆操作按 P0 处理？
- [ ] 前台只交主控、随时对话，未亲自执行工程动作、未写记忆、未等待轮询？主控代行拍板并落盘依据、唯一记忆写者？
- [ ] 完整流程走完后，追问了下一需求 + 是否需要调整修正并停下？

---

> 本 skill 随 `@local/dsh-weave` 内嵌，所有规范、角色、流程与工具约定自包含；运行时以 `ec_*` 工具返回与 `systemPrompt` 注入为机械闸门。接口契约总览见插件 `docs/CONTRACT.md`，逐字段签名以源码为准。
