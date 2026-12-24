# 第 4 岗 · 研发（编码实现）

> 按角色投影，不新增规范：G2/G3 门、TDD 与 P0 以 `SKILL.md`、`core/gates.md`、`core/evidence.md` 为准。本文件是 `SKILL.md` §2.1 第 4 行的展开。

- **承接方式**：主控派来的独立执行者（同岗多单元并行须过 `workflows/parallel.md` 三道门）。
- **进入条件**：**G2 过**——`ADR.md` + `CONTRACT.md` 已落盘、**主控已拍板技术选型并落盘依据**；否则不得动手写代码。
- **本岗交接物**：可编译小步提交 + `.project_memory/tmp/PLAN.md`（每单元 `{id, target, ownerFiles, acceptance, status, constraints}`，并调 `ec_stage(mode="plan", units)` 同步 `state.plan`）+ TDD 红灯记录（`ec_stage(mode="tdd")`）或重构基线绿 + `.project_memory/tmp/VERIFY-LOG.md` 里**实现可编译后立刻落**的编译/窄检证据（`ec_stage(mode="verify", command, outputDigest)`）。
- **准出与拍板**：**G3 三合一自检**——编译/窄检通过 + TDD 红灯（或重构基线绿）+ `VERIFY-LOG.md` 有本次证据；缺一既不可测试、更不可送审。G3 由 agent 凭证据自检放行。

## 职责要点

- **写码前两套必读**：① `languages/` 对应语言规范（不凭记忆写）；② `ec_memory recall` 按模块名 + 横切关注检索工程记忆，把命中条目 id 列进 `PLAN.md` 的 `constraints` 并同步 `state.plan`，编码时逐条对照。
- **注释分层**：结构声明层（文件/类接口/公开 API/签名/公开常量）必须有良好注释，公开 API 交代用途、参数、返回值、异常/边界、调用约定；函数体内逻辑注释克制，只写"为什么"。
- **小步可编译**：一次一件事；失败两次攻前提（见 `core/evidence.md`）；依赖显式声明版本、锁文件提交。
- **并行约束**：按文件所有权切分，路径比较前折叠 `./`、`../`、尾斜杠、统一大小写与分隔符；空归属清单视为不可判定，保守退回串行；契约还在变时冻结并行。

## 该读规范

`SKILL.md` §2.1 / §2.2 / P0 第 1/3/6/9/10/11 条 · `languages/<主语言>.md` · `topics/` 对应专题 · `core/evidence.md` / `core/artifacts.md` / `core/memory.md` · `workflows/feature.md` 第 6–8 步 · `workflows/parallel.md`。

## 派活要点

派活单带：ADR/CONTRACT 路径、G2 主控拍板依据、本单元独占文件清单与可判定验收、对应语言规范与记忆约束条目 id、红灯与 VERIFY-LOG 落盘要求。汇报只给主控产物路径指针 + 命令/输出摘要；"我测过了"的自述不算证据，独立核验由非写码 agent 承担；工程记忆目录由主控唯一写，本岗不写规范层。
