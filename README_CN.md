# dsh-weave

[English](README.md) | 中文

> **一语织物（Weave）** —— 吩咐一声，八岗分工织成交付。

**本插件来自另一个项目：[一语织物（Weave）通用 skill](https://github.com/zycskylove520/weave)。** 那个项目是纯 Markdown、不绑定任何 agent 软件的代码工程规范；**如果你不用 DSH，或想要不依赖 DSH 的版本，请直接使用它**。本仓库是它针对 DeepSeek Harness 的特化实现——把工程纪律做成 DSH 里可调用的工具、面板与多 agent 流水线。

把一语织物（Weave）的工程纪律搬进 DeepSeek Harness：固定两层八角色、主控代行拍板并落盘依据、阶段门、交接物落盘、工程记忆与收尾门合规硬判定。

> DSH 专用插件。只依赖 DSH 自带的 `@deepseek-ai/*` 系统插件，不依赖任何市场第三方插件。

## 它解决什么

- 主 agent 既跟用户对话又自己动手，无法随时响应
- 需求没确认就写码，做到一半发现方向错了
- 改完只说"应该没问题"，拿不出真实命令和输出
- 项目规范散在聊天里，换个会话就丢
- 复杂任务一个 agent 扛到底，没人分工、没人复核

## 安装

需要 DSH >=0.4.0-alpha.1、Node >=22.19.0（与 `package.json` `engines` 一致；不做旧版本兼容）。

1. 克隆本仓库：`git clone https://github.com/zycskylove520/dsh-weave.git`
2. DSH → 设置 → 插件 → 添加插件 → 选择本仓库目录。
3. 启用 `@local/dsh-weave`，并在**新建会话**的模式芯片从「标准模式」切换到「织物模式」（Agent preset `weave`）。

插件由 Host 基座（`weaveRuntime`、hooks、HTTP/SSE）与 `preset-weave` 声明的织物模式作用域装配组成，后者提供 **6 个 `ec_*` 工具**（4 核心 + 2 面板，均须显式传 `projectRoot`）、`/ec` 命令与 `systemPrompt.section`；标准模式不装配这些能力。**状态唯一真相源为 `<项目根>/.ec-state/state.json`**（远端 `@别名:/...` 经 `ctx.subprocess` ssh 同构读写；本机路径与远端标签同构），宿主侧完全不持有 `.ec-state` 落盘，只维护易失内存投影（`Map<projectRoot,{state,display,subscribers,ownerSessionId}>` + 内存 ring buffer + `callIds` hook 去重表）并通过 hook 广播与 SSE 推给面板。

## 三种使用场景

### 1. 第一次用（空项目）

在新建会话切到「织物模式」后，直接说你要做什么。**第一步它一定会先问你一句**是否在 `<当前会话所处目录>` 进行工程构建（默认候选取会话目录，不是 DSH 自己的 profile 目录）——这是**强制前置询问**，发生在任何目录状态判断之前，不可跳过；你确认或换路径后，若该根尚无 `<root>/.ec-state/state.json`，先 `ec_stage(mode="init-state", projectRoot)` 原子初始化（只过宿主 cwd 守卫、不依赖内存绑定，已存在返回 `STATE_EXISTS` 不覆盖），再由 `ec_panel_bind` 绑定工程根（或在面板点 `⌖` 订阅），所有 `ec_*` 工具显式传这个已确认的 `projectRoot`，宿主侧零 `.ec-state` 落盘。**落定并绑定之后**才按目录实际状态分三种情况走（见下节）。

### 2. 融入已有项目

> 以下三种情况都在**第一步"是否在此目录构建"的强制前置询问、`init-state`（如需）与 `ec_panel_bind` 绑定之后**才判断。

- **有代码、尚无记忆**：**不询问、直接建库**——由主控派单一承接 agent 通读源码，沉淀架构、命名和习惯（每条带文件路径证据），建起 `.project_memory/`（6 个职责目录 architecture/conventions/api-contracts/data-model/testing/build + 3 个根文件 INDEX/status/open-questions + tmp/，目录所有权用空文件 `.weave` 标记），主控核验后向用户汇报。不擅自大改。
- **代码和记忆都在**：先读 `INDEX.md` 按现有约定干活；写业务/核心代码前用 `ec_memory recall` 按线索检索全规范层，把命中条目 id 列入 `.project_memory/tmp/PLAN.md` 的 constraints（每个并行单元各自检索，无命中标「无既有约定」）。

### 3. 下一次

不用重讲项目背景。在织物模式新会话里直接说新需求，读已有记忆接着上次的约定走；写码前先 `ec_memory recall` 检索套用，有长期约定变化会写回规范层，下次自动生效。

## 运行原理（概览）

**固定两层八角色（DSH 特化，不做能力分流）**：

| 层 / 角色 | 它做什么 | 谁拍板 |
|---|---|---|
| 第 0 岗 · **前台（总前台）** | 与你对话：听懂需求、首轮用 `ask_user_question` 弹窗确认项目根、必要时弹阻塞提问卡片确认意图并代后台提问、把工作交给主控、转述有证据的结论、随时回复；用 DSH 原生异步委派向主控异步问进度，不等待/轮询、不弹阶段门/人工确认卡、不亲自写任何工程产物或记忆文件 | 不拍板 |
| 第 1 岗 · **主控** | 管理六大执行岗、事件驱动汇总、代行 G1/G2/go-no-go 拍板并落盘依据、**唯一记忆写者**（收集全部汇报后先更新工程记忆目录再向前台汇报） | **主控完全代人行拍板**（依据落盘进 PRD/ADR/发布记录；Config `gateAuthority=user` 可切回 DSH 人工确认卡） |
| 第 2–7 岗 · 六执行岗 | 产品 / 架构 / 研发 / 测试 / 评审 / 运维，按交接物依赖**严格保序**；研发岗文件不重叠单元可条件并行（三道门） | G3 由 agent 凭红灯 + 验证证据自检 |

**异步交互直接使用 DSH 原生能力**：`subagent` 立即返回并在完成时自动唤醒；前台分派完即结束本轮，后续消息随时可达；收到无需说话的通知时输出 `NO_REPLY`（或宿主等价静默标记）结束本轮。没有通用能力检测与同步降级分支。

**收尾三项硬判据**：门合规 + 两层角色模型 + 主控已登记记忆更新，全真才可宣称完成；门合规是二元判定（复用 GATE-LOG，不设评分）。

## 提供的 agent 工具

| 工具 | 作用 |
|---|---|
| `ec_stage` | 查阶段/门状态（`query` 含 `stateFileExists`）、**无绑定先初始化（`init-state`，仅过宿主 cwd 守卫，已存在返回 `STATE_EXISTS` 不覆盖）**、记录门放行（`confirm-gate`：G1/G2 默认主控须给 `decisionBasis` 依据指针；G3 须给 `command`+`outputDigest`）、取下一执行岗位或并行单元（`next-role`）、开新任务（`new-task`）、记 TDD 红绿灯（`tdd`/`green`）、记验证证据（`verify`）、落结构化 PLAN 单元（`plan`）、登记主控记忆已更新（`memory-updated`）、**收尾门合规硬判定（`compliance`，纯计算不写盘）** |
| `ec_artifact` | 生成交接物模板（落盘 + 登记指针）或校验结构；`path` 只能落在 `.project_memory/tmp/` 内，越界返回 `ARTIFACT_OUTSIDE_TMP` |
| `ec_memory` | `.project_memory/` 建库（6 职责目录 + 3 根文件 + tmp）/ 写规范（五件套 + 内容质量软警告）/ `query` / `recall` / `audit` 质量分 ≥60 / `patch`。**主控为唯一记忆写者，每次任务完成后必须刷新至最新并调 `ec_stage(mode="memory-updated")` 登记（审计提示，不机械拦截；建库初始落盘由单一承接 agent 独占、主控核验）** |
| `ec_gate_metrics` | GATE-LOG 记录与回看（`.project_memory/tmp/GATE-LOG.md`，每行一条 JSON，六字段：日期/阶段/门/结果 拦住\|通过\|绕过/缺什么/处置），以及 `action="compliance"` 收尾门合规二元判定 |
| `ec_panel_bind` | 绑定工程根并把 `<projectRoot>/.ec-state/state.json` 快照装入宿主内存广播；`STATE_MISSING` 不创建任何宿主文件；未绑定时写口硬拒 `PANEL_NOT_BOUND` |
| `ec_panel_update` | 仅发布纯展示白名单 `{title?,note?,badge?}`，不读写 `state.json`、不触发 hook 重读 |

另有 `/ec` 命令（`status` / `next` / `new-task` / `tdd` / `green` / `verify` / `plan` / `gate` / `go-no-go` / `memory-updated` / `compliance` / `metrics` / `memory`）。**先确认项目根；若缺 `state.json` 先 `ec_stage(mode="init-state", projectRoot)`，再用 `ec_panel_bind(projectRoot)` 或面板 `⌖` 订阅/绑定工程根**；工程状态只存 `<projectRoot>/.ec-state/state.json`，宿主侧零 `.ec-state` 落盘。面板按 `sessionId` 订阅 `GET /api/weave/stream?session=<sid>`，首帧 `snapshot` 渲染该会话订阅的任务卡片列表（通常 1 张，可多张），后续 `state`（携带完整 `card` 派生字段）/`display`/`subscribed` 事件由双 hook 微任务异步 + `callId`/digest 双重幂等广播增量刷新，断线由浏览器 `EventSource` 自动携带 `Last-Event-ID` 作会话作用域过滤补发/过期重同步，`onopen` 用内存订阅重建会话订阅。`⌖` 订阅/取消订阅工程根（可粘贴 `@别名:/...` 或选 `GET /workspace` 候选根提示），`⟳` 仅作强制重拉快照兜底；面板不主动读 `state.json`。默认 `gateAuthority='controller'` 时不弹人工确认卡（仅展示主控拍板状态）。

## 配置

- **项目路径是文本标签**：本机绝对路径或远端 `@别名:/路径` 均可，状态与记忆落 `<projectRoot>/.ec-state/state.json` 与 `<projectRoot>/.project_memory/`；全部 6 个工具与 HTTP 路由均须显式传 `projectRoot`，宿主 cwd/profile 内的路径由 `HOST_CWD_WRITE_BLOCKED` 硬拒，不回退到该目录，缺根/空标签/畸形远端标签返回 `INVALID_INPUT`。错误语义：`STATE_MISSING`（`ec_panel_bind` 缺文件且不创建）、`STATE_EXISTS`（`init-state` 已存在不覆盖）、`PANEL_NOT_BOUND`（宿主内存未绑定，写口零文件写入；只读/纯计算口与 `init-state` 除外）。
- **门规则与并行阈值**：Config `gates`、`thresholds.minFilesForParallel`（默认 2）、`gateAuthority`（默认 `'controller'`，可选 `'user'` 保留 DSH 人工确认卡）。
- **中英双语**：面板/文案走 DSH 系统 locale，设置里切语言即时生效。

## 适用范围

**适合**：有规模或多人/多 agent 协作、需要可审计过程、质量重于速度的代码工程；生产代码、开源项目、团队项目。

**不适合**：纯闲聊、查资料、非代码任务。

**所有代码任务（含小改动/增量功能）一律严格走六执行岗流水线**，不得以"小功能、增量、直接改"为由跳过任何岗位。识别到用户提出**新需求**时，先调 `ec_stage(mode=new-task)` 归档旧状态并重置，再从 product 岗重新走完整流程；工程记忆与已确认项目根保持不变。

**机械硬门与审计**：① 写口按顺序过 `HOST_CWD_WRITE_BLOCKED` → `PANEL_NOT_BOUND`：宿主内存无该 `projectRoot` 绑定时，写口（`ec_stage` 除 `init-state` 外写模式、`ec_artifact(create)`、`ec_memory` 写类、`ec_gate_metrics(record)`、`ec_panel_update`、`/action` 写分支）硬拒 `PANEL_NOT_BOUND`；`init-state` 仅过宿主 cwd 守卫用于无绑定先初始化；`compliance`、`ec_artifact(validate)`、`list`/`recall`/`audit` 等只读/纯计算口不写盘、不受绑定门阻塞。写口成功后由 `tools/post-execute`（主）+ `tools/result`（兜底）经微任务异步重读项目 `state.json`、按 `callId` + digest 双重幂等广播给 subscribers；重启后未绑定由「prompt 重绑定红线 + `PANEL_NOT_BOUND`」双重兜底。② G3 无条件要求 TDD 红灯（`ec_stage mode=tdd`）+ 验证证据（`ec_stage mode=verify`），否则 `TDD_RED_MISSING`/`VERIFY_MISSING` 拦住；③ 门放行须交接物齐全、`decisionBasis` 依据落盘；④ 收尾门合规二元判定（`ec_stage mode=compliance`）核验 GATE-LOG 覆盖、依据指针、拦住闭合与收尾三项；⑤ 记忆写者做审计提示与登记，不做机械拦截。会话头每轮注入反合理化红线（含"前台顺手做了算了""主控说拍板了"）。

## 已知限制

- 门是工具层机械闸门 + 会话头纪律，不是工具调用拦截器；agent 仍需遵守工具返回。
- **CT-U04（已知限制/待复核）**：浏览器 `EventSource` 请求头与自动重连的 Network 抓取受 DSH GUI 401 Cookie 认证栅栏且无 `--remote-debugging-port` 限制；同源栅栏（same-origin 200 / cross-origin 403）与 `Last-Event-ID` 补发/过期重同步子项已实测闭合。
- **CT-U05（已知限制/待复核）**：live `/workspace?session=<sid>` 的会话 UUID↔工作区映射同样受 401 拦截；`workspaceRegistry.list()` 契约与 `sessionIds` 候选根匹配语义已实测闭合。
- 内存投影与订阅全易失，宿主重启后需重新 `⌖`/`ec_panel_bind`；项目 `state.json` 本身是唯一持久真相源。

## 项目文档

- `docs/CONTRACT.md`：接口契约总览（单一真相源为 `.project_memory/tmp/CONTRACT.md`：6 个工具、HTTP/SSE、内存投影、hook 广播、错误码与 Client 契约）
- `docs/ADR-PARALLEL.md`：研发岗条件并行设计
- `docs/PRD.md`：需求基线与验收标准
- `docs/DETAIL.md`：插件详情（设置页展示）
- `skill/SKILL.md`：本插件内嵌的 DSH 专用 skill（`weave-dsh`，完全自包含，不依赖外部 skill）

## 目录结构

```
dsh-weave/
├── src/host/       # 插件 host 半（入口 index.js、门服务、规则、工具、命令、记忆/远端后端）
├── src/client/     # 插件 client 半（index.js，exports './client'）
├── skill/          # 内嵌 DSH 特化 skill（SKILL.md + core / roles / workflows / topics / languages）
├── docs/           # CONTRACT / PRD / ADR-PARALLEL / DETAIL
├── locale/         # 中英双语
└── tests/          # node:test 单元测试
```

## 开发

```bash
node --check <每个 js>          # 语法检查（package.json check 清单 18 文件，node >=22.19.0）
node --test tests/*.test.js     # 单元测试（node:test，零外部依赖）
```

0.2.10 验证基线（实测）：`node --check` 18/18、`node --test tests/*.test.js` 298/298（63 suites，0 fail，含 6 组 14 条边界矩阵与贪吃蛇 Web Demo 端到端编排），真实 Electron 宿主树 6 个 `ec_*` 工具全部注册，`ec_panel_bind` 绑定 T4 显示真实进度，宿主 cwd `.ec-state` 零落盘。

## 许可证

MIT
