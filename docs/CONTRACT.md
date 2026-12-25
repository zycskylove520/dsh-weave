# CONTRACT · 宿主零落盘内存投影 + 面板 SSE 绑定（接口契约总览）

> **契约权威**：逐字段签名以本包 `src/host/` 与 `src/client/` 源码为准；本文件是面向实现与集成的契约总览，面向使用者请见 `README.md` / `docs/DETAIL.md`。
> **版本要求**：DSH `>=0.3.0-rc.5`、Node `>=22.19.0`（与 `package.json` `engines` 一致）。
> **边界声明**：本篇管本插件的外部接口与错误语义概览（Agent 工具、HTTP/SSE 路由、内存投影、hook 广播、真实宿主契约与 Client 契约）；不管内部实现算法（见 `.project_memory/tmp/ADR.md`）、不重复 PRD 验收条目（见 `.project_memory/tmp/PRD.md`）。

---

## 0. 全局不变式

- **真相源唯一**：工程状态只存 `<projectRoot>/.ec-state/state.json`（远端 `@别名:/绝对路径` 经 `fs-backend.js` / `remote-fs.js` 走 `ctx.subprocess` ssh）；宿主侧零 `.ec-state` 落盘。
- **绑定优先**：已绑定根时跳过首轮项目根确认；未绑定时，若本会话前序已确认过同一候选根则直接沿用、不再弹窗；否则本机路径仅允许一次只读存在性检查 `<候选根>/.project_memory/INDEX.md`（固定参数 `{"pattern":"INDEX.md","path":"<候选根>/.project_memory"}`）——**命中则直接视为已确认项目根、不弹确认框**；**未命中或远端 `@别名:/...` 标签则必须 `ask_user_question` 弹窗仅确认项目根**（首轮不预问功能细节，需求澄清由产品岗主导、可多轮）。确认后经 `ec_panel_bind` 绑定并装入宿主内存投影（面板 `⌖` 仅可在已绑定根间订阅/取消订阅，不可绑定新根）；宿主内存无该 `projectRoot` 绑定时写口硬拒 `PANEL_NOT_BOUND`，重启后由「织物模式首轮入口 + `PANEL_NOT_BOUND`」双重兜底。若 `<root>/.ec-state/state.json` 尚未创建，先调 `ec_stage(mode="init-state", projectRoot)` 解除死锁（仅过宿主 cwd 守卫、不依赖内存绑定，已存在返回 `STATE_EXISTS` 不覆盖），再 `ec_panel_bind(projectRoot)`；`ec_panel_bind` 缺文件返回 `STATE_MISSING` 且不创建任何文件。
- **写口广播**：`tools/post-execute`（主）+ `tools/result`（兜底）监听写口成功，经 `Promise.resolve().then(...)` 微任务异步调度 `refreshFromProject(store, gate, root)`，以 `store.callIds`（`call:${exec.callId}`）去重 + `state.json` 内容摘要判等双重幂等广播；失败/只读/未绑定调用不触发广播，读失败只记有界内存告警不阻断工具原结果。面板不主动读 `state.json`、不定时轮询。
- **全内存订阅**：`Map<projectRoot,{state,display,subscribers:Set<sessionId>,ownerSessionId}>` + 有界 ring buffer（容量 100，单调递增十进制事件 ID，事件带 `session: string|null`）+ `Map<sessionId, Set<projectRoot>>` + `callIds: Map<string, Promise>`；任何路径不得落盘绑定、订阅或事件日志。
- **结果形状统一**：成功 `{ok:true, ...}`；失败 `{ok:false, error:{code, message, details}}`。6 个工具与 HTTP 路由均须显式传 `projectRoot`（不得从宿主 cwd/profile 派生默认根，缺根或畸形远端标签返回 `INVALID_INPUT`）。写口顺序过两道守卫：`HOST_CWD_WRITE_BLOCKED`（宿主 cwd/profile containment）→ `PANEL_NOT_BOUND`，**`ec_stage(mode="init-state")` 例外只过前者**；只读/纯计算口只过前者，不受 `PANEL_NOT_BOUND` 阻塞且不写 `state.json`。

## 1. 错误码

- 绑定与初始化：`PANEL_NOT_BOUND`（宿主内存无绑定，零文件写入）、`STATE_MISSING`（`<projectRoot>/.ec-state/state.json` 不存在，`ec_panel_bind`/`POST /bind` 不创建任何文件）、`STATE_EXISTS`（`init-state` 时状态已存在，不覆盖）、`HOST_CWD_WRITE_BLOCKED`（`projectRoot` 折叠 `..` 后落入宿主 cwd/profile，文件写入次数为 0）。
- 既有领域码：`INVALID_INPUT`、`NOT_USER_CONFIRMED`、`MISSING_ARTIFACT`、`NO_EVIDENCE`、`GATE_NOT_PASSED`、`GATE_ORDER`、`PATH_OUT_OF_ROOT`、`STORAGE_UNAVAILABLE`、`INVALID_MEMORY_ENTRY`、`ARTIFACT_OUTSIDE_TMP`、`ARTIFACT_SCHEMA_FAIL`、`NOT_CONTROLLER_CONFIRMED`、`NO_DECISION_BASIS`、`GATE_COMPLIANCE_FAILED`、`TDD_RED_MISSING`、`VERIFY_MISSING`。
- HTTP 层：领域错误/非法 JSON → 400；异源 → 403；未知路由 → 404；未预期异常 → 500。
- `PANEL_NOT_BOUND` 覆盖：`ec_stage` 写模式（`confirm-gate`/`new-task`/`tdd`/`green`/`verify`/`plan`/`memory-updated`/`go-no-go`/`role`）、`ec_artifact(create)`、`ec_memory(init/write/patch)`、`ec_gate_metrics(record)`、`ec_panel_update`、`/action` 写分支。只读/纯计算模式（`query`/`next-role`/`compliance`、`validate`、`list`/`recall`/`audit`）与 `init-state` 不阻塞（其中 `init-state` 仅过 `HOST_CWD_WRITE_BLOCKED`）；`compliance` 为纯计算、`ec_artifact(validate)` 为纯读不登记指针；`ec_stage(query)` 返回 `stateFileExists:boolean`，只读判定文件存在性。

## 2. Agent 工具（6 个 · 宿主 `defineTool` 属性映射 DSL）

6 个工具 = 4 个核心工具（`src/host/tools.js`）+ 2 个面板工具（`src/host/panel-tools.js`），均经真实宿主 `defineTool(spec)` 编译后交 `ctx.tools.register`；`parameters` 为隐式 object 根的属性映射（全部 `projectRoot` 属性级 `required:true`），`output.schema = {type:'object', properties:{}, additionalProperties:true}`。宿主依赖经 `candidateRoots`/`fromHostTree`/`loadHostDeps` 从宿主树（含 Electron 打包树 `resources/app/dsh`）解析；取不到宿主 `defineTool` 时显式报错并跳过注册，不使用伪等价兜底。

| 工具 | 用途 | 关键契约 |
|---|---|---|
| `ec_panel_bind` | 绑定工程根并装入内存广播 | 入参 `{projectRoot, sessionId?}`；`sessionId` 缺省时取 `exec.agent.session.id`，仅订阅发起绑定的会话，其他会话不自动订阅；成功返回 `{ok:true, projectRoot, stateFileExists:true, state, display, subscribers, ownerSessionId, eventId}`；缺文件 `STATE_MISSING` 且不创建文件；重复绑定幂等 |
| `ec_panel_update` | 仅发布纯展示信息 | `display` 白名单 `{title?,note?,badge?}`，未知键或空对象 `INVALID_INPUT`；绝不读写 `state.json`，不触发 hook 重读 |
| `ec_stage` | 阶段/门/岗位/证据/计划/在岗登记/发布/合规 | `query` 返回 `stateFileExists` 等只读视图；`init-state` 仅过 `HOST_CWD_WRITE_BLOCKED`（缺文件原子写、已存在 `STATE_EXISTS`）；其余写模式过两道守卫；G1/G2 主控拍板须 `decisionBasis`，G3 须 `command`+`outputDigest`，`go-no-go` 须显式 `approve`/`reject` 与 `decisionBasis`；`role` 主控派发岗位时登记 `state.pipeline.role`（面板活动节点权威来源）；`compliance` 纯计算不写盘，且要求 `state.plan` 单元全 `done` |
| `ec_artifact` | 交接物模板与结构校验 | `create` 过守卫并登记指针；`validate` 纯读校验不登记指针；`path` 只能落 `.project_memory/tmp/`，越界 `ARTIFACT_OUTSIDE_TMP` |
| `ec_memory` | 工程记忆建库/五件套/检索/审计 | `init`/`write`/`patch` 过守卫；`query`/`recall`/`audit` 只读；五件套与 `qualityScore ≥60` 语义不变 |
| `ec_gate_metrics` | GATE-LOG 六字段记录与合规判定 | `record` 过守卫；`list`/`compliance` 只读；落 `.project_memory/tmp/GATE-LOG.md` |

织物模式不调用任何外部任务树插件，进度展示统一由织造面板承担，`state.plan` 与 `GATE-LOG` 独立维护机械判据。

## 3. HTTP 路由（`/api/weave` prefix · 本机同源）

所有路由先过 `fenceReject` 与 `sameOriginOk`（异源 403），POST 体上限 1,000,000 字节。

| Method | Path | 输入 | 成功输出 |
|---|---|---|---|
| POST | `/bind` | `{projectRoot, sessionId?}` | `{ok:true, projectRoot, stateFileExists:true, state, display, subscribers, ownerSessionId, eventId}` |
| GET | `/stream` | `?session=<sid>` 必填；`?lastEventId` 可选回退 | `text/event-stream`；首帧快照 + 事件（§4） |
| GET | `/subscriptions` | `?session=<sid>` | `{ok:true, session, projectRoots:string[]}` |
| POST | `/subscriptions` | `{sessionId, action:'subscribe'\|'unsubscribe'\|'set', projectRoot?, projectRoots?}` | `{ok:true, sessionId, projectRoots:string[]}`；订阅未绑定根返回 `PANEL_NOT_BOUND` |
| GET | `/snapshot` | `?projectRoot=<root>` 或 `?session=<sid>`（`⟳` 兜底） | 调幂等 `refreshFromProject` 后返回 `{ok:true, cards:[SnapshotCard...], at}` |
| GET | `/workspace` | `?session=<sid>` | `{ok:true, session, workspace:{path,title}\|null}`（仅 `⌖` 候选项提示，不自动绑定） |
| POST | `/action` | `{projectRoot, kind:'gate'\|'confirm-gate'\|'go-no-go'\|'reject'\|'command'\|'metrics'\|'next-role', ...}` | 沿用只读与 `gateAuthority='user'` 确认语义；写分支过守卫 |

## 4. SSE 帧与 `Last-Event-ID`

帧格式：`id: <generation>:<单调递增十进制序号>` / `event: <snapshot|state|display|subscribed>` / `data: <lossless JSON 单行>`。`generation` 每次 `createPanelStore()` 唯一生成。

- **首帧 `snapshot`**：`{type:'snapshot', session, cards: SnapshotCard[], at}`；`SnapshotCard = {projectRoot, state, display, stateFileExists:true, nextRole, mode, parallelRoles, pendingConfirm, recordedDecisions, gateCompliance}`，只含该会话订阅的工程根（通常 1 张，可多张）。
- **`state` / `display` / `subscribed`**：`state` 事件携带完整 `card: SnapshotCard`（含派生字段，client 增量合并无需 `⟳`）；`state`/`display` 仅推给 `binding.subscribers` 中的会话；`subscribed` 为会话级事件，只发目标 `sid` 活跃流，携带 `{type:'subscribed', session, projectRoots, eventId, at}`。任一事件不向未订阅该根的会话透出工程状态。
- **`Last-Event-ID`**：浏览器 `EventSource` 重连自动携带；`replayPlanOf` 第 4 参数 `{sessionId, subscribedRoots, generation}` 校验代际并按会话与订阅根过滤，同代有效 ID 只补发 `序号 > lastEventId 序号` 且属于该会话订阅根的事件（补发为空发 `: replay-complete\n\n`）；**跨代/纯数字旧 ID（含进程重启后的旧 ID）必然触发完整 `snapshot` 全量重同步**，不会与新代际序号碰撞。client `es.onopen` 调 `restoreSubscriptions`：先 GET 当前订阅、合并断线期间的新增根、仅补订缺失根（不覆盖宿主订阅）。**订阅与连接生命周期解耦**：`req.on('close')` 仅在本流仍为活跃流（代际校验）时调 `closeSessionStream` 清理该流，**保留显式订阅**，因此切到其他会话 >2s 再切回时重连首帧快照直接恢复面板；显式取消订阅（`⌖`）才删订阅；宿主插件卸载 / 软件关闭时由 `apply` 的 disposer 调 `clearSession` 清理全部订阅与流，不落盘。

## 5. Hook 与真实宿主契约

- **Hook**：`tools/post-execute` 为 waterfall `(exec, result, next)`，须 `return next()`，成功后 `Promise.resolve().then(...)` 微任务异步调度 `refreshFromProject`；`tools/result` 为 emit `(exec, result)` 兜底，以 `store.callIds`（`call:${exec.callId}`）+ `state.json` 内容摘要双重幂等去重。`refreshFromProject` 未绑定或摘要未变不广播，读失败只写有界内存告警、不阻断工具原结果。
- **`systemPrompt.section`**：由 `@local/dsh-weave/preset` 在织物模式作用域注册 `{name:'weave', order:10300, text:()=>renderWeaveModeSection(store)}`（排在 DSH 内置 `DEPLOYMENT_PERSONA_SUFFIX=10200` 之后，避免紧贴 `MCP_SERVERS=3100` 描述被误判为工具说明）；无绑定首轮即输出完整入口序列、系统级优先级声明、前台禁止工具清单与两层八角色纪律，无需任何触发口令。
- **其它宿主依赖**：`ctx.get('subprocess')` 远端驱动、`sameOriginOk`/`fenceReject` 同源认证、`workspaceRegistry.list()` 仅作 `⌖` 候选项提示。

## 6. Client 契约与 slot

- 按 `props.sessionId` 建 `new EventSource('/api/weave/stream?session=' + encodeURIComponent(sid))`，监听 `snapshot`/`state`/`display`/`subscribed` 维护卡片列表并逐 `projectRoot` 渲染 1～N 张任务卡；断线由浏览器自动携带 `Last-Event-ID` 重连。
- `⌖` 打开订阅面板，提交 `POST /subscriptions` 订阅/取消订阅工程根（可粘贴 `@别名:/...` 或选 `GET /workspace` 候选根提示）；`⟳` 仅调 `GET /snapshot` 强制重拉快照兜底；不做定时轮询、不主动读 `state.json`。
- `EcConfirmCard` 保留 controller 授权不弹顶栏浮层修复：`if (!pending || pending.by !== 'user') return null`；React 19 `useSyncExternalStore` 经 `view.version` 单调递增触发重渲染，会话销毁时立即关闭 SSE。
- 四个 slot：`main`（keyed `key:'weave'`）、`conversation.view`（`id:'weave'`, embedded）、`conversation.input.left`（空占位）、`shell.overlay`。内联 `DICT` 与 `locale/{zh,en}.json` 展平后逐键一致，`useSyncExternalStore` locale 机制不变。

## 7. 交接物与事实分级

九类交接物（`PRD`/`ADR`/`CONTRACT`/`PLAN`/`PROGRESS`/`TEST-REPORT`/`BRIEF`/`FINDINGS`/`RELEASE`）、字段与两层八角色流水线见本包 `skill/core/artifacts.md`；`[实测]` / `[实测纠正]` / `[交接]` / `[设计]` / `[待实测]` 五级标签见 `core/evidence.md`。
