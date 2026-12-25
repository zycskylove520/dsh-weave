![Loom panel](preview.svg)

**一语织物（Weave）**把 [Weave 通用 skill](https://github.com/zycskylove520/weave) 的方法论搬进 DeepSeek Harness：吩咐一声，八岗分工织成交付。固定**两层八角色**（前台 → 主控 + 六执行岗）、主控代行拍板并落盘依据、阶段门、交接物、工程记忆与收尾门合规硬判定。需要 DSH `>=0.3.0-rc.5`、Node `>=22.19.0`（与 `package.json` `engines` 一致）；以「织物模式」Agent preset 为唯一入口，在 preset 作用域提供 6 个 `ec_*` 工具（4 核心 + 2 面板）、`/ec` 命令与 `systemPrompt.section`。

## 能做什么

- **两层八角色**：前台与你对话并只把工作交主控（DSH 原生异步委派、随时可对话、不等不轮询）；主控管理六执行岗、代行 G1/G2/go-no-go 拍板并落盘依据、作为工程记忆唯一写者；六执行岗按交接物依赖严格保序，研发岗可条件并行。
- **阶段门可视化**：面板实时显示当前阶段、G1/G2/G3 状态、主控拍板依据、门合规判定与缺失交接物。
- **内存投影 + SSE 推送**：宿主侧零 `.ec-state` 落盘，只维护易失内存投影；写口成功由 `tools/post-execute`（主）+ `tools/result`（兜底）微任务异步重读项目 `state.json` 并按 `callId` + 内容摘要双重幂等广播，面板按 `sessionId` 订阅 `GET /api/weave/stream?session=<sid>` 渲染该会话订阅的 1～N 张任务卡（断线自动携带 `Last-Event-ID` 作会话作用域过滤补发/过期重同步，并在 `onopen` 重建订阅）。`⌖` 订阅/取消订阅工程根（可粘贴 `@别名:/...` 或选 `GET /workspace` 候选根提示），`⟳` 仅兜底强制重拉快照；未绑定写口硬拒 `PANEL_NOT_BOUND`。
- **交接物落盘**：PRD / ADR / CONTRACT / PLAN / Brief / Release 模板生成与结构校验，跨会话可续。
- **工程记忆**：`ec_memory` 维护 `.project_memory/`（6 职责目录 + 3 根文件 + tmp/），五件套规范 + `recall` 检索套用 + `audit` 质量分 ≥60；每次任务完成后由主控刷新至最新并登记（审计提示，不机械拦截）。
- **收尾门合规硬判定**：复用 GATE-LOG 六字段，二元核验适用门覆盖、主控拍板依据与 G3 证据指针、拦住闭合及收尾三项硬判据，全真才宣称完成。
- **本地 / 远程同构**：`projectRoot` 支持 `@别名:/远端路径` 标签，远程经 DSH 原生 `ctx.subprocess` 执行，不依赖第三方插件。

## 怎么用

首轮由前台用 `ask_user_question` 弹窗选项确认项目根；确认后若 `<项目根>/.ec-state/state.json` 尚不存在，先调 `ec_stage(mode="init-state", projectRoot)` 原子初始化（只过宿主 cwd 守卫、不依赖内存绑定；已存在返回 `STATE_EXISTS` 不覆盖），再用 `ec_panel_bind(projectRoot)` 绑定（面板 `⌖` 仅可在已绑定根间订阅/取消订阅，不可绑定新根），之后所有 `ec_*` 工具显式传该 `projectRoot`。`/ec status` 查看当前状态；`/ec next` 查下一执行岗；`/ec compliance` 做收尾门合规判定；`/ec memory-updated` 登记主控记忆已更新。会话头「织造面板」打开完整面板。

## 说明

- 门是"工具层机械闸门 + 会话头纪律"，不是工具调用拦截器；agent 仍需遵守工具返回。
- 状态唯一真相源是 `<projectRoot>/.ec-state/state.json`；宿主侧零 `.ec-state` 落盘，重启后绑定与订阅清空，由「织物模式首轮入口 + `PANEL_NOT_BOUND`」双重兜底。错误语义：`STATE_MISSING`（`ec_panel_bind` 缺 `state.json`，不创建文件）、`STATE_EXISTS`（`init-state` 已存在，不覆盖）、`HOST_CWD_WRITE_BLOCKED`（宿主 cwd/profile 路径硬拒）、`PANEL_NOT_BOUND`（内存未绑定，写口零写入；只读/纯计算口与 `init-state` 不受此限）。
- 需要 DSH >=0.3.0-rc.5（Node >=22.19.0），新建会话切换「织物模式」。
