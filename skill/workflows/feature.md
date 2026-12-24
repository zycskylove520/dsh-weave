# 编排：新功能（需求到交付）

1. **需求澄清**：三句复述 + 四问 + 验收标准（见 `core/artifacts.md` 的 `prd`）。写不出"什么算做完了"→ 只问一个问题，不猜。
2. **G1 门（硬）**：核对 `PRD.md` 存在、验收标准可判定、**主控已拍板并落盘 `decisionBasis`**；不满足 → 停在此处，禁止进入第 3–5 步、尤其禁止写实现代码（`ec_stage(mode="confirm-gate", gate="G1", decisionBasis=...)`）。
3. **现状勘察**：按 `core/memory.md` 检索工程记忆 + 读要改的代码及其调用方 + **读 `languages/` 对应语言规范**。
4. **方案设计**：模块划分/数据流/接口契约/异常路径；非平凡设计写双草图（见 `topics/api-design.md`）；复杂方案先交主控拍板。
5. **G2 门（硬）**：核对 `ADR.md` + `CONTRACT.md` 已落盘、**主控已拍板选型并落盘依据**；不满足 → 停在方案，禁止开工写代码。
6. **计划分解**：3–10 步，每步一动作 + 可判定验收，写 `.project_memory/tmp/PLAN.md`；每单元记 `{id, target, ownerFiles, acceptance, status, constraints}`；调 `ec_stage(mode="plan", units)` 同步 `state.plan`，并行时 ownerFiles 归一化后互不重叠。
7. **编码实现**：遵循语言规范与工程记忆约定；公开 API 注释硬要求；写码前 `ec_memory recall` 命中条目 id 列进 `PLAN.md` 的 `constraints` 并逐条对照。**写新增/修 bug 实现前先调 `ec_stage(mode="tdd")` 记红灯**；实现可编译后**立刻**调 `ec_stage(mode="verify", command, outputDigest)` 落窄检证据（G3 证据，不要等门后才补）。
8. **G3 门（硬）**：核对 ① 可编译、窄检过；② TDD 红灯记录 `ec_stage(mode="tdd")`（无例外）；③ `VERIFY-LOG.md` 有本次证据。三项缺一既不可测试、更不可送审（`ec_stage(mode="confirm-gate", gate="G3", command, outputDigest)`）。
9. **测试**：新增逻辑的单元/集成测试，覆盖正常/边界/异常；改完跑测试转绿并调 `ec_stage(mode="green")` 记绿灯输出。
10. **验证**：窄检→全套→贴真实输出；每条真实命令落 `VERIFY-LOG.md`，证据分级（见 `core/evidence.md`）。
11. **联调（按需）**：多模块拼起来验证时端到端跑通关键路径，每类状态写入验"写后能读到"。
12. **用户验收（按需）**：对照 PRD 验收标准逐条核，不合并成一句"都通过了"（见 `core/artifacts.md`）。
13. **评审自审**：`BRIEF.md` + `FINDINGS.md`，4 轮封顶；should/nit 逐条标明修/已知限制。
14. **交付**：交付说明 + PR（见 `core/artifacts.md` 的 `release`）。
15. **发布（按需）**：涉及上线部署时出发布三件套，**主控在部署前检查门全真后拍板 go/no-go 并落盘依据**。
16. **更新工程记忆 + 门合规硬判定（硬约束）**：先由**主控唯一写者**按 `core/memory.md` 刷新工程记忆目录至最新并调 `ec_stage(mode="memory-updated")` 登记（否则 compliance 机械判据必失败）；再调 `ec_stage(mode="compliance")` 做收尾门合规二元判定（适用门覆盖、主控拍板依据与 G3 证据指针、拦住闭合、收尾三项全真）。
17. **追问**：完整流程走完后，前台问下一需求 + 是否需要调整修正并停下。若本轮是新需求，先调 `ec_stage(mode="new-task")` 归档旧状态并重置，不复用上一需求的门状态。
