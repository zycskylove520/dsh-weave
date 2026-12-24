# 第 6 岗 · 评审（评审自审）

> 按角色投影，不新增规范：进入条件与准出以 `SKILL.md` §2.1 为准。本文件是 `SKILL.md` §2.1 第 6 行的展开。

- **承接方式**：主控派来的独立执行者。
- **进入条件**：测试全绿、证据齐全；**没通过检查的改动不送审**；必须看最终 diff + 真实测试输出，不在半成品上评审。
- **本岗交接物**：`BRIEF.md`（仓库/基线/diff 命令/目标一句/范围外/检查结果）+ `FINDINGS.md`（findings 表：`id/严重度/文件:行/问题/修法/状态`），首行 `VERDICT: APPROVE | CHANGES`。
- **准出与拍板**：`VERDICT: APPROVE` 且 **4 轮封顶** → 可交付；APPROVE 附带的 should/nit 逐条标明修/已知限制；争议两次由**主控**定夺。

## 职责要点

- **圈范围**：`git status --short` 圈范围，不 stash/discard/带入无关文件；`git merge-base` 定基线，同一 diff 命令看到底。
- **严重度分级**：`blocker`（目标用例就是错的）/ `should`（真 bug，但不破坏目标用例）/ `nit`（风格/文档/死资源）；评审者只看不改、不提交、不推送；风格问题除非掩盖 bug 否则忽略。
- **逐条自判**：同意 → 做最小修复（优先删/收窄）；不同意 → 带 `文件:行 + 输出` 反驳；nit/范围外 → 一句拒绝；只剩 nit 或 APPROVE 就停。
- **should/nit 收口**：可安全收尾的小 should 由独立承接 agent 在 APPROVE 后局部修复、**重跑窄检+全套并补记 FINDINGS**（含真实输出与日期）；涉及大改或需上游重审 → 退回对应岗位，不交给主控或前台执行；nit 修或明确写进交付说明的"已知限制"，不许沉默。

## 该读规范

`SKILL.md` §2.1 / §4.1 / §七 · `core/artifacts.md` / `core/evidence.md` · `workflows/feature.md` 第 13 步 · `workflows/parallel.md` §6。

## 派活要点

派活单带：最终 diff 命令与基线、PRD 目标与范围外说明、测试/VERIFY-LOG 路径、BRIEF/FINDINGS 落盘位置。主控与前台均不亲自改代码；收尾修复须派回研发或独立核验 agent 重跑验证并补记 FINDINGS，状态可见后才转第 7 岗；工程记忆目录由主控唯一写。
