# 核心规范 · 交接物与指针登记

> 本篇管 9 类交接物的生成、落点与结构校验；不管交接物里的门条件（见 `gates.md`）。

## 1. 落点与工具

- 所有交接物统一落 `<项目根>/.project_memory/tmp/<文件名>`，不散落项目根；`ec_artifact` 的 `path` 只能落在 `tmp/` 内，越界返回 `ARTIFACT_OUTSIDE_TMP`。
- `ec_artifact create` 生成模板并**自动登记指针进 `state.artifacts` 与 `state.pipeline.handoffs`**（role 键）；`ec_artifact validate` **纯只读校验结构，不登记指针、不写 `state.json`**（指针登记仅限 `create`，须过 `HOST_CWD_WRITE_BLOCKED` → `PANEL_NOT_BOUND` 与 tmp 路径约束）。
- `ec_artifact create` 先过 `HOST_CWD_WRITE_BLOCKED`，在宿主内存无该 `projectRoot` 绑定时返回 `PANEL_NOT_BOUND` 且零文件写入；须先按「`ec_stage(mode="init-state", projectRoot)`（若缺 `state.json`）→ `ec_panel_bind(projectRoot)`」绑定，写成功由双 hook 微任务异步 + callId/digest 去重重读项目 `state.json` 并广播。
- 交接只传路径指针，不把正文塞进聊天；子 agent 自述不作证据。

## 2. 九类交接物

| 键 | 文件 | 产出岗 | 必含字段（最小结构） |
|---|---|---|---|
| `prd` | `PRD.md` | 产品 | 目标 / 用户与场景 / 用户故事 / 优先级 / 验收标准(可判定) / 开放问题 |
| `adr` | `ADR.md` | 架构 | 状态 / 目标与非目标 / 总体架构 / 模块清单 / 数据模型 / 风险与取舍 / 待拍板 |
| `contract` | `CONTRACT.md` | 架构 | 模块边界 / 公开 API 签名 / 数据流 / 错误语义 / Config schema / EcState JSON / 工具约定 |
| `plan` | `PLAN.md` | 研发 | 每单元 `{id, target, ownerFiles, acceptance, status, constraints}`；文件所有权不重叠；写完须调 `ec_stage(mode="plan", units)` 同步 `state.plan` |
| `progress` | `PROGRESS.md` | 研发（长任务接力） | 五节 `Goal` / `Done` / `Next` / `Open questions` / `Key facts` |
| `testReport` | `TEST-REPORT.md` | 测试 | 测试代码指针 / 覆盖率 / 边界异常 / 真实输出 / 证据分级(实测/推断/猜测) |
| `brief` | `BRIEF.md` | 评审 | 变更摘要 / 风险 / 验证结论 |
| `findings` | `FINDINGS.md` | 评审 | `{id, severity, file:line, issue, fix, status}`；首行 `VERDICT: APPROVE | CHANGES`；4 轮封顶 |
| `release` | `RELEASE.md` | 运维 | 发布清单 / 回滚预案 / 观察项 / go-no-go（主控拍板依据） |

## 3. 推进逻辑

`ec_stage(mode="next-role")` 按 product→architect→developer→tester→reviewer→ops 推进：上游交接物全部落盘才放行下一岗；部分落盘则阻塞在缺失键（`blockedBy`）；上游缺陷冻结下游、退回修订。研发岗满足三道门时返回形态 B 并行单元（见 `workflows/parallel.md`）。
