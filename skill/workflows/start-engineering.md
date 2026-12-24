# 编排：「开始工程」入口（两段式）

> 适用：用户发出「开始工程」四个字。本文件是 `SKILL.md` §五 的操作序列。

## 第一段 · 项目根确认（强制前置，不可绕过）

1. 读取当前会话目录作为默认候选（**不是 DSH profile 目录**，也不是宿主进程工作目录的插件目录）。
2. 明确问用户一句：「是否在 `<候选目录>` 进行工程构建？若是请确认，或告诉我另一个项目根目录。」
3. **用户确认前不得写任何文件**；确认后按以下顺序解除新工程死锁并绑定（之后所有 `ec_*` 工具显式传该 `projectRoot`）：
   - ① 先调 `ec_panel_bind(projectRoot)`（或在面板点 `⌖` 订阅）；若 `<projectRoot>/.ec-state/state.json` 不存在，返回 `STATE_MISSING` 且**不创建任何文件、不装内存广播**。
   - ② 调 `ec_stage(mode="init-state", projectRoot)` 原子写初始状态；该入口**仅过 `HOST_CWD_WRITE_BLOCKED`、不依赖内存绑定、不写宿主文件**；若状态已存在返回 `STATE_EXISTS` 不覆盖。
   - ③ 再调 `ec_panel_bind(projectRoot)` 装入易失内存投影 + hook 广播 + SSE 推送。
   宿主侧零 `.ec-state` 落盘：状态唯一真相源 `<projectRoot>/.ec-state/state.json`；其余写口未绑定硬拒 `PANEL_NOT_BOUND`（只读/纯计算口 `query`/`next-role`/`compliance`/`validate`/`list`/`recall`/`audit` 不受此限，且 `compliance`/`validate` 为纯计算/纯读不写盘）。
4. 项目根支持本机绝对路径与远端 `@别名:/路径` 标签；落在宿主 profile/进程工作目录内返回 `HOST_CWD_WRITE_BLOCKED`，路径 containment 按宿主 fs 语义校验（见 `topics/security.md`）。

## 第二段 · 按目录实际状态三分支（仅在项目根确认后）

| 状态 | 动作 |
|---|---|
| 已有项目代码（存在源码/项目文件），尚无 `.project_memory/` | **不再询问，直接建库**（按 `init-project-memory.md` 五步） |
| 目录为空（无任何项目文件） | 才问用户想做什么，再进入需求循环 |
| 已有 `.project_memory/` | 才问用户继续上轮、开新需求还是重建 |

**误判防护**：判定"已有代码"看是否存在真实源码/项目文件；不要因为源码注释、README 里提到 ADR/PRD/流程字眼就误判成"走过流程"而停下来问用户。

## 建库与汇合

建库五步见 `init-project-memory.md`（init → 通读源码 → tmp/PLAN.md 覆盖映射 → 五件套落盘 → `ec_memory audit` ≥60）；建库完成后由主控核验并登记 `memory-updated`，再汇入需求循环（`feature.md` 第 1 步）。建库不是终点，不在此处停下。
