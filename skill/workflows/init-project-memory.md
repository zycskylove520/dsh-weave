# 编排：工程记忆主线（织物模式入口）

> 适用：项目根已由用户确认并经 `ec_panel_bind` 绑定之后的建库/读库操作。前置根确认见 `workflows/weave-mode-entry.md`。

## 前置红线（与 `SKILL.md` §五 常驻版一致）

1. 项目根未确认前**不得写任何文件**；确认后按「`ec_stage(mode="init-state", projectRoot)`（若缺 `state.json`）→ `ec_panel_bind(projectRoot)`（或面板 `⌖` 订阅）」顺序解除死锁再执行写口，否则 `PANEL_NOT_BOUND`；`HOST_CWD_WRITE_BLOCKED` 拦宿主 cwd/profile，`STATE_EXISTS` 表示 `init-state` 目标已存在且不覆盖，`STATE_MISSING` 仅作误先 bind 的兜底错误语义；所有写入路径必须落在已确认项目根内、不越界，宿主侧零 `.ec-state` 落盘，写成功由双 hook 微任务异步 + `callId`/digest 去重广播经 SSE 刷新面板。
2. 记忆目录默认 `<项目根>/.project_memory/`，所有权标记为空文件 `.weave`；**新建目录后第一步就写它**。目录存在但无标记（名冲突）绝不写入，改用 `.project_memory_engineer/` 并同样打标记。

## 建库五步

1. **init**：`ec_memory init` 建 6 职责目录 + 3 根文件 + tmp + 各目录 overview.md 边界声明桩。
2. **通读**：按构建单元/顶层目录分批把整个项目源码读完，读不透不进下一步；至少记录六类信息：设计风格与分层架构（→ `architecture/`）、代码编写风格与命名习惯（→ `conventions/style.md`）、注释习惯（→ `conventions/comments.md`）、错误处理与日志模式（→ `conventions/erroring.md`）、对外接口契约（→ `api-contracts/`）、数据结构约定（→ `data-model/`）。大工程由主控派只读子代理并行通读、单一承接 agent 汇总。
3. **规划**：在 `.project_memory/tmp/PLAN.md` 写逻辑文档树 + 覆盖映射表（源码顶层目录/模块类别 → 归属文档）。
4. **落盘**：按五件套（`[KIND ID]` + 陈述 + `证据:` 行 + `记录:` 日期·等级）落盘；职责目录按主题分篇，overview.md 只留总览指针（≤2KB）；RULE ≥35%、高频动作 ≥3 条配方式 RULE（抄哪个文件→改哪几处→怎么验证）、证据主体是路径+模式描述、清单式计数改写成规律、bug 用 `[OPEN BUG-NN]` 五件套、禁本机绝对路径与插件实现幻觉条目。
5. **自检**：`ec_memory audit` 得 `qualityScore ≥60` 且贴出报告才算过自检；内容完成度按五件套条目 ≥12 且 `tmp/PLAN.md` 已落盘判定，空骨架不算完成。

## 汇合与续用

建库后由主控核验并调 `ec_stage(mode="memory-updated")` 登记，再汇入需求循环（`workflows/feature.md` 第 1 步）。后续每次写业务/核心代码前先 `ec_memory recall` 检索套用；每次任务完成后由主控刷新至最新。
