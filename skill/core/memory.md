# 核心规范 · 工程记忆与唯一写者

> 本篇管 `.project_memory/` 的结构、五件套内容规格、检索套用与主控唯一写者纪律；不管交接物模板（见 `artifacts.md`）。

## 1. 目录结构

`<项目根>/.project_memory/`：
- **6 个职责目录**：`architecture/` / `conventions/` / `api-contracts/` / `data-model/` / `testing/` / `build/`（build 独立于 architecture；按主题分文件，overview.md 只留总览指针）
- **3 个根文件**：`INDEX.md`（导航）/ `status.md`（项目状况快照）/ `open-questions.md`（框架问题清单）
- **`tmp/`**：执行临时产物区（PLAN / PROGRESS / GATE-LOG / VERIFY-LOG / BRIEF / FINDINGS / notes 等），不进规范层、INDEX 不登记、可清理
- 目录所有权标记：空文件 `.weave`（存在即一语织物创建/接管；目录已存在但无标记时自动认领并补写标记，统一落 `.project_memory/`，无降级目录）

## 2. 内容规格（五件套）

职责目录每条陈述必须逐行齐全，缺一即 `INVALID_MEMORY_ENTRY`：

```
## [RULE R-XXX-01] 一句话规则
证据: 项目内相对路径（模式描述，不写瞬时行号）
记录: YYYY-MM-DD · 实测|推断|用户约定
```

- 四种 kind：`RULE` / `FACT` / `DECISION` / `OPEN`；写规则不写清单，高频动作写成配方（抄哪个文件 → 改哪几处 → 怎么验证）。
- 事实等级（实测/推断/用户约定）与核实状态（已复核/待复核）正交分列；证据主体是路径 + 模式描述，行号仅括号内辅助。
- 禁本机绝对路径、禁把插件自身实现写成项目约定；bug 用 `[OPEN BUG-NN]` 五件套，禁止散文列表。
- `tmp/` 与 3 根文件免五件套校验，写自由文本。

## 3. 检索套用与建库质量闸

- 写业务/核心代码前：`ec_memory recall` 按「模块名 + 横切关注」检索（字面整句优先、零命中分词/二元组回退、相关性排序），把命中条目 id 列进 `.project_memory/tmp/PLAN.md` 的 `constraints`，并调 `ec_stage(mode="plan")` 同步 `state.plan`；无命中标「无既有约定」。每个并行单元各自检索。
- 织物模式建库五步：`ec_memory init` → 分批通读源码（架构/风格/注释/错误处理/接口/数据结构六类维度）→ tmp/PLAN.md 逻辑文档树+覆盖映射 → 五件套落盘 → `ec_memory audit` 质量分 ≥60（RULE ≥35%、配方 ≥3 条含验证、条目 ≥12、无清单式/纯行号证据/single-file-dump）。

## 4. 主控唯一写者 + 每次任务完成后必更新

- **主控是工程记忆目录唯一写者**：前台与六执行岗不写规范层；建库初始落盘由单一承接 agent 独占、主控核验（防并发冲突与格式漂移）。`ec_memory` 不做机械写者拦截，按审计提示与登记落实。
- **绑定前置门**：`ec_memory` 的写类 `init`/`write`/`patch` 在宿主内存无该 `projectRoot` 绑定时返回 `PANEL_NOT_BOUND` 且零文件写入；先按「`ec_stage(mode="init-state", projectRoot)`（若缺 `state.json`）→ `ec_panel_bind(projectRoot)`（面板 `⌖` 仅可在已绑定根间订阅/取消订阅，不可绑定新根）」顺序绑定，宿主侧零 `.ec-state` 落盘；`query`/`recall`/`audit` 只读不受绑定门阻塞。
- **每次任务完成后必须更新至最新**：至少刷新 `status.md` 状况快照、核对 `INDEX.md` 指针，规范/决策变化写回职责目录（标日期带证据），问题进 `open-questions.md`；**无规范变更也不得跳过**。
- 更新完成后调 `ec_stage(mode="memory-updated")`（或 `/ec memory-updated`）登记 `memoryUpdatedByController=true`，作为收尾三项硬判据之一；须在向前台汇报之前完成。
- 项目根确认前"不得写任何文件"的红线优先；非代码任务不触发本规范。
