# 编排：研发岗条件并行（形态 B）

> 主控管理的六执行岗按交接物依赖严格保序（形态 A）；仅研发岗内部在**三道门全过**时启用条件并行（形态 B）。DSH 原生支持多 agent，不做单 agent 降级。

## 1. 三道门

| 门 | 判据 | 不满足时 |
|---|---|---|
| 能力门 | 调用方未显式关闭 `capabilities.subagent=false`（DSH 默认可用） | 退回形态 A 顺序执行 |
| 任务形状门 | `state.plan` 中 `todo` 候选单元 ≥2；**所有未完成单元（todo+doing）**的 `ownerFiles` 两两不重叠（按 `posix.normalize` 折叠 `./`/`../`/尾斜杠、统一大小写与分隔符后判重）；无空归属清单、无重复 id | 顺序执行，不制造假并行 |
| 收益门 | 候选单元数 ≥ `thresholds.minFilesForParallel`（默认 2） | 顺序执行 |

## 2. 执行与回退

- `ec_stage(mode="next-role")` 在下一执行岗为 `developer` 且三道门全过时返回 `{role:'developer', roles:[单元id], mode:'B', units:[...]}`；主控按单元分别派独立上下文 subagent，每单元**各自**做 `ec_memory recall` 与 TDD 红灯 + 窄检证据落盘。
- 上游交接物（ADR/CONTRACT）有缺陷 → **冻结全部下游并行单元**，退回上游修订，不让下游带病写。
- 某单元失败 → 只回退该单元，其它成果保留；连续 2 次失败攻前提。
- lead/主控集成时重跑窄检+全套 + 端到端关键业务路径（"写后能读到"），对照各单元 `PLAN.md` 的 constraints 核写法一致性；子 agent 自述不算证据。
