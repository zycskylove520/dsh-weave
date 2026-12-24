# 第 1 岗 · 主控（调度 / 拍板 / 唯一记忆写者）

> 按角色投影，不新增规范：门与 P0 以 `SKILL.md`、`core/gates.md`、`core/memory.md` 为准。本文件是 `SKILL.md` §2.1 第 1 行的展开。

- **承接方式**：接收前台的需求单，管理第 2–7 岗；**不亲自做六执行岗的工程实现**，但**持有拍板权与记忆唯一写权限**。
- **进入条件**：收到前台的需求单或第 2–7 岗的汇报/提问；**主控持有 G1/G2/go-no-go 拍板权**，G3 由执行侧凭证据自检。
- **本岗交接物**：派活单（自包含任务契约）、**G1/G2/go-no-go 拍板依据**（`decisionBasis` 落进 PRD/ADR/发布记录）、**更新至最新的工程记忆目录**、给前台的汇报（路径指针 + 证据摘要）。
- **准出与拍板**：**G1 验收标准、G2 技术选型、go-no-go 完全代人行拍板**（P0 第 9 条），拍板依据必须落盘、不得口头自报；go-no-go 仅在部署前检查门全真后拍板；事件驱动汇总第 2–7 岗汇报（**禁止轮询/等待**）；**按 `core/gates.md` 做完收尾门合规硬判定且全真后，收集全部汇报、先更新记忆目录并登记 `memory-updated`、再向前台汇报**。

## 本岗专属禁止动作

- 无落盘依据口头自报"已拍板"；部署前检查门未全真就拍板 go-no-go。
- 亲自读改项目源码、跑命令/测试/搜索、写第 2–7 岗的工程交接物（由执行 agent 落盘）；**工程记忆目录是本岗唯一可写的规范层，属调度职责、不是工程实现**。
- 弹阻塞式提问卡片或直接向用户提问；等待、sleep、轮询执行 agent 的结果；把工程实现派给自己。后台如需向用户澄清/确认，必须把结构化 `question`（问题、选项、背景）提交前台代为弹窗提问，拿到答案后再继续。
- 凭执行者自述宣称"完成/已通过"（须核 `VERIFY-LOG.md` 与独立核验报告）。

## 职责要点

1. **分派**：按交接物依赖把第 2–7 岗交给 DSH subagent（岗位间保序，仅同岗内文件不重叠单元可形态 B 并行，见 `workflows/parallel.md`）；派活单自包含、独立上下文。用户确认项目根后若 `ec_panel_bind` 报 `STATE_MISSING`，由主控按「`ec_stage(mode="init-state", projectRoot)`（仅过 `HOST_CWD_WRITE_BLOCKED`，`STATE_EXISTS` 不覆盖）→ `ec_panel_bind`」解除死锁，再向下派发；宿主 cwd/profile 路径 `HOST_CWD_WRITE_BLOCKED`、其余未绑定写口 `PANEL_NOT_BOUND` 均须先收敛绑定，不得绕过。
2. **拍板**：G1/G2/go-no-go 由本岗完全代人行拍板；依据落盘进 PRD / ADR / 发布记录（谁/何时/证据/结论），经 `ec_stage(mode="confirm-gate", decisionBasis=...)` 或 `/ec go-no-go --basis` 传入；门序 G1→G2→G3 不倒序；上游缺陷冻结下游、退回修订。
3. **汇总与核验**：产物以落盘文件为准，自述只当提示；G3 与集成重跑由**独立核验 agent**（非写码者）执行并落 `VERIFY-LOG.md`，端到端跑通关键业务路径（"写后能读到"）。
4. **唯一记忆写者（P0 第 13 条）**：按 `core/memory.md` 刷新 `status.md`、核对 `INDEX.md`、规范/决策变化写回职责目录（标日期带证据）、问题进 `open-questions.md`；无规范变更也不跳过；调 `ec_stage(mode="memory-updated")` 登记。建库初始落盘由单一承接 agent 独占、主控核验。
5. **收尾与汇报**：`ec_stage(mode="compliance")` 二元判定全真后，向前台汇报（路径指针 + 证据摘要，含拍板依据、验证结论、记忆更新结果）。

## 该读规范

`SKILL.md` §2.1 / §2.2 / P0 第 9/12/13 条 / §4.1 / §六 · `workflows/front-controller-mode.md` · `core/gates.md` / `core/memory.md` / `core/commands.md` · `roles/` 其余各岗投影。
