# 核心规范 · 工具、命令与面板速查

> 本篇管 DSH 宿主提供的工具、命令、面板与内存广播；具体门规则见 `gates.md`，记忆规格见 `memory.md`。

## 1. 六个 agent 工具

| 工具 | 作用 |
|---|---|
| `ec_stage` | `query` 读状态（含 `stateFileExists`）；**`init-state` 无绑定先初始化（仅过 `HOST_CWD_WRITE_BLOCKED`，已存在 `STATE_EXISTS` 不覆盖）**；`confirm-gate`（G1/G2 默认主控须 `decisionBasis`，`requireEvidence` 门还须 `command`+`outputDigest`；G3 须 `command`+`outputDigest`）；`next-role` 下一执行岗/并行单元；`new-task` 归档并重置；`tdd`/`green`/`verify` 记红绿灯与验证证据；`plan` 同步 `state.plan`；`memory-updated` 登记主控记忆已更新；`go-no-go` 主控拍板发布决策（须 `decision` + `decisionBasis`）；`role` 主控登记当前实际在岗岗位（面板流水线活动节点权威来源）；`compliance` 收尾门合规硬判定（纯计算不写盘） |
| `ec_artifact` | `create` 生成交接物模板并登记指针；`validate` **纯读校验结构、不登记指针、不写 `state.json`**；`path` 只能落 `.project_memory/tmp/` |
| `ec_memory` | `init` 建 6 目录+3 根文件+tmp；`write` 写规范（职责目录五件套校验）；`query` 按需读；`recall` 写码前检索套用；`audit` 建库自检与 `qualityScore ≥60`；`patch` 按 id 条目级更新 |
| `ec_gate_metrics` | GATE-LOG 六字段 `record` / `list`；`action="compliance"` 收尾门合规二元判定（与 `ec_stage(mode="compliance")` 同形） |
| `ec_panel_bind` | 先确认项目根，再绑定并把 `<projectRoot>/.ec-state/state.json` 装入宿主内存广播；缺文件返回 `STATE_MISSING` 且不创建任何宿主文件；重复绑定幂等 |
| `ec_panel_update` | 仅发布纯展示白名单 `{title?,note?,badge?}`，不读写 `state.json`、不触发 hook 重读 |

所有工具均**必填 `projectRoot` 标签**（本机绝对路径或 `@别名:/远端路径`；缺省/空标签/畸形远端标签返回 `INVALID_INPUT`，不回退宿主 cwd），状态与记忆落 `<projectRoot>/.ec-state/state.json` 与 `<projectRoot>/.project_memory/`；宿主侧零 `.ec-state` 落盘。

| 错误码 | 语义 |
|---|---|
| `HOST_CWD_WRITE_BLOCKED` | `projectRoot` 落入宿主 cwd/profile containment（远端标签豁免）；所有写口与绑定口第一道门，零文件写入 |
| `PANEL_NOT_BOUND` | 宿主内存无该 `projectRoot` 绑定；写口第二道门，零文件写入；只读/纯计算口（`query`/`next-role`/`compliance`、`validate`、`list`/`recall`/`audit`）与 `init-state` 不受此限 |
| `STATE_MISSING` | `ec_panel_bind` / `POST /bind` 时 `<root>/.ec-state/state.json` 不存在；不创建文件、不装内存广播 |
| `STATE_EXISTS` | `ec_stage(mode="init-state")` 时状态已存在；不覆盖、不写宿主文件 |

**新工程绑定顺序（前台执行）**：用户点选确认项目根 → 若缺 `state.json` 先 `ec_stage(mode="init-state", projectRoot)` 原子初始化（仅过 `HOST_CWD_WRITE_BLOCKED`，已存在返回 `STATE_EXISTS` 不覆盖）→ `ec_panel_bind(projectRoot)`（面板 `⌖` 仅可在已绑定根间订阅/取消订阅，不可绑定新根）装内存广播。`STATE_MISSING` 仅是误先 bind 时的兜底错误语义，不是规定步骤。写口成功后由 `tools/post-execute`（主）+ `tools/result`（兜底）以 `Promise.resolve().then(...)` 微任务异步调度 `refreshFromProject`，`store.callIds`（`call:${exec.callId}`）去重 + `state.json` 摘要判等双重幂等广播给 subscribers；失败/只读/未绑定不触发，读失败只记有界内存告警。

## 2. `/ec` 子命令

`status` / `next` / `new-task` / `tdd --test <指针> --out <摘要>` / `green --out <摘要>` / `verify --cmd <命令> --out <摘要>` / `plan --units '<JSON数组>'` / `gate <G1|G2|G3> --basis <依据> [--cmd <命令> --out <摘要>] [--confirm]` / `go-no-go <approve|go|reject|no-go> --basis <依据>` / `role <product|architect|developer|tester|reviewer|ops>` / `memory-updated` / `compliance` / `metrics [条数]` / `memory <init|write|query|recall|audit|patch> [--file=名] [--id=ID] [--status=状态] [--kind=类型]`。含空格的参数用引号包裹；`--root <项目根>` 可显式指定根。

## 3. 会话头、内存投影与面板

- `systemPrompt.section` 在每次 assemble 同步读内存绑定：无论绑定与否都注入「两层八角色硬纪律 + 前台/后台边界 + 收尾合规判定 + 反合理化红线」；未绑定注入首轮入口（确认项目根，零阶段/门数字），已绑定则**跳过首轮项目根确认**，注入阶段、未过门、下一执行岗、缺失交接物与主控拍板依据。
- 面板按活跃 `sessionId` 订阅 `GET /api/weave/stream?session=<sid>`，首帧 `snapshot` 渲染该会话订阅的任务卡片列表（通常 1 张，可多张），后续 `state`（携带完整 `card` 派生字段）/`display`/`subscribed` 事件增量刷新；断线由浏览器 `EventSource` 自动携带 `Last-Event-ID` 按会话与订阅根作用域过滤补发或过期全量 `snapshot` 重同步，`onopen` 先 GET 当前订阅、合并断线期间新增根并仅补订缺失根（不覆盖宿主订阅）。面板不主动读 `state.json`、不定时轮询。
- `⌖` 仅在**已绑定**工程根间订阅/取消订阅（`POST /api/weave/subscriptions`，订阅未绑定根返回 `PANEL_NOT_BOUND`；可粘贴 `@别名:/...` 或选 `GET /workspace` 候选根提示）；`⟳` 仅作兜底强制重拉快照（`GET /snapshot?session=`）。
- 默认 `gateAuthority='controller'` 时 `shell.overlay` 不弹人工确认卡（仅展示主控拍板状态）；`gateAuthority='user'` 时显示确认/退回卡。
- HTTP API（本机同源）：`POST /bind`、`GET /stream`、`GET|POST /subscriptions`、`GET /snapshot`、`GET /workspace`、`POST /action`；同源认证沿用 `sameOriginOk`/`fenceReject`，异源 403。
