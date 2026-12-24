# 核心规范 · 阶段门与收尾门合规

> 本篇管 G1/G2/G3 的进入条件、主控拍板依据与收尾门合规硬判定；不管具体交接物模板（见 `artifacts.md`）与验证证据格式（见 `evidence.md`）。

## 1. 阶段门（工具层机械闸门 + 会话头纪律）

| 门 | 守在哪个边界 | 放行条件 | 机械落点 |
|---|---|---|---|
| G1 | 产品 → 架构 | `PRD.md` 落盘登记；**主控拍板验收标准并落盘 `decisionBasis`**（如 `PRD.md §验收标准`） | `ec_stage(mode="confirm-gate", gate="G1", decisionBasis=...)`；缺依据报 `NO_DECISION_BASIS`，确认方不符报 `NOT_CONTROLLER_CONFIRMED` |
| G2 | 架构 → 研发 | `ADR.md` + `CONTRACT.md` 落盘登记；**主控拍板技术选型并落盘 `decisionBasis`** | 同上 `gate="G2"`；G1 未过先拍 G2 报 `GATE_ORDER` |
| G3 | 研发 → 测试/评审 | 编译/窄检通过 + TDD 红灯记录 + 至少一条验证证据 | `ec_stage(mode="confirm-gate", gate="G3", command, outputDigest)`；无红灯报 `TDD_RED_MISSING`，无验证报 `VERIFY_MISSING` |
| go-no-go | 交付 → 发布 | 评审交接物齐或已进入 delivery，部署前检查门全真；**主控拍板并落盘依据** | `/ec go-no-go approve --basis <依据>` 或 `POST /action`（`gateAuthority='user'` 时由人拍板）；缺依据报 `NO_DECISION_BASIS` |

- 门序 **G1→G2→G3 禁止倒序**；门未过不得进入下游、不得写实现代码、不得送审。
- 默认 `gateAuthority='controller'`：主控完全代人行拍板，**不得口头自报**，依据落进 PRD/ADR/发布记录（谁/何时/证据/结论）。Config `gateAuthority='user'` 可切回 DSH 人工确认卡（此时须 `userConfirmed=true`）。
- **绑定前置门（硬）**：宿主 cwd/profile 路径一律 `HOST_CWD_WRITE_BLOCKED`；除 `init-state` 外，宿主内存无该 `projectRoot` 绑定时写模式返回 `PANEL_NOT_BOUND` 且零文件写入；先 `ec_stage(mode="init-state", projectRoot)`（若缺 `state.json`）→ `ec_panel_bind(projectRoot)`（面板 `⌖` 仅可在已绑定根间订阅/取消订阅，不可绑定新根）再过阶段门，重启后同样须重绑定。`init-state` 仅过宿主 cwd 守卫、不依赖内存绑定，已存在返回 `STATE_EXISTS` 不覆盖；`query`/`next-role`/`compliance` 与 `validate`/`list`/`recall`/`audit` 为只读/纯计算口，不受 `PANEL_NOT_BOUND` 阻塞且不写 `state.json`。

## 2. 收尾门合规硬判定（二元，不设评分）

宣称"完成"前，主控调 `ec_stage(mode="compliance")`（或 `ec_gate_metrics(action="compliance")` / `/ec compliance`），复用 `.project_memory/tmp/GATE-LOG.md` 六字段 JSON 行（日期/阶段/门/结果 拦住\|通过\|绕过/缺什么/处置），逐条核验：

1. **覆盖**：G1/G2/G3 均已 `passed` 且在 GATE-LOG 各有「通过」行、无「绕过」；涉及发布还须 `releaseDecision` 已落定。
2. **依据**：G1/G2（及 go-no-go）有 `decisionBasis` 落盘指针，G3 有 `evidence` 命令与验证清单（`user` 模式改为认可人确认时刻）。
3. **拦住闭合**：凡「拦住」行之后有同门「通过」行。
4. **收尾三项硬判据**：门合规 + `roleModel==='two-tier'` + `memoryUpdatedByController===true`，全真才 `passed=true`；任一不满足退回对应门补做，**不得宣称完成**。

合规判定为**纯计算、不写 `state.json`**：结果仅在本次返回中给出，`state.gateCompliance` 当前恒为 `null`（面板与 `/ec status` 不回显该判定结果）。

## 3. 状态格式

`<项目根>/.ec-state/state.json` 是工程状态唯一真相源；宿主侧零 `.ec-state` 落盘，只维护易失内存投影 + 双 hook 微任务异步广播 + SSE 推送。`ec_stage(mode="new-task")` 归档旧状态到 `<项目根>/.ec-state/history/` 并重置，工程记忆与已确认项目根不变；绑定缺失写口返回 `PANEL_NOT_BOUND`，`ec_panel_bind` 时状态文件不存在返回 `STATE_MISSING`（不创建文件），`ec_stage(mode="init-state")` 已存在返回 `STATE_EXISTS`（不覆盖）。
