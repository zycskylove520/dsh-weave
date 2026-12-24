/**
 * prompt-section.js —— systemPrompt.section 的纯内存投影文本（CONTRACT §7.1）。
 * 无绑定时只输出重绑定红线（零阶段/门数字）；有绑定时按绑定根输出阶段/门/下一岗位与工程纪律。
 * 只读内存绑定；不读宿主 cwd、不自动绑定 workspaceRegistry、不写盘。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { DEFAULT_PIPELINE, nextRole as nextRolePure } from './rules.js'
import { joinFor } from './ec-path.js'
import { parseRemoteRoot } from './remote-fs.js'
import { getRoleDefaults } from './gate-service.js'

const REBIND_REDLINE = [
  '一语织物：宿主内存尚未绑定任何工程根（重启后旧绑定已清空，宿主不保留旧绑定）。',
  '重绑定红线：请在织造面板用 ⌖ 订阅/绑定工程根，或调用 ec_panel_bind(projectRoot)；绑定前所有写口返回 PANEL_NOT_BOUND，不会注入阶段数字。',
  '若项目尚无 `.ec-state/state.json`，先调 `ec_stage(mode="init-state", projectRoot)` 再 `ec_panel_bind(projectRoot)`（init-state 仅过宿主 cwd 守卫，不依赖内存绑定，已存在返回 STATE_EXISTS 不覆盖）。',
].join('\n')

/**
 * 渲染 systemPrompt.section 文本（每次 assemble 同步读内存绑定）。
 * @param {object} store createPanelStore() 创建的易失内存容器
 * @returns {string} 注入文本
 */
export function renderPromptSection(store) {
  const projects = store?.projects
  if (!projects || projects.size === 0) return REBIND_REDLINE
  const lines = []
  for (const [projectRoot, binding] of projects) {
    lines.push(...renderBinding(projectRoot, binding))
  }
  return lines.join('\n')
}

/**
 * 单个绑定根的 prompt 段落。
 * @param {string} projectRoot 已绑定工程根
 * @param {object} binding ProjectBinding
 * @returns {string[]} 文本行
 */
function renderBinding(projectRoot, binding) {
  const state = binding?.state
  if (!state) return [`一语织物：项目根=${projectRoot} 的状态快照缺失，请重新 ec_panel_bind(projectRoot)。`]
  const pending = ['G1', 'G2', 'G3'].filter((g) => !state.gates[g].passed)
  const role = nextRolePure(state, DEFAULT_PIPELINE, {
    capabilities: { ...getRoleDefaults().capabilities },
    thresholds: { ...getRoleDefaults().thresholds },
  })
  const missing = Object.entries(state.artifacts).filter(([, v]) => !v).map(([k]) => k)
  const allComplete = Object.values(state.artifacts).every((v) => Boolean(v))
  const out = [
    `一语织物：已绑定项目根=${projectRoot}`,
    `流程：阶段=${state.stage}；未过门=${pending.join(',') || '无'}；`
    + `下一岗位=${role.role ?? '(无)'}（阻塞=${role.blockedBy ?? '无'}）`,
    `缺失交接物=${missing.join(',') || '无'}；门规则见 ec_stage 工具，拍板方=${state.gateAuthority ?? 'controller'}（主控代行拍板，依据落盘）。`,
    '两层八角色（硬，DSH 特化）：固定 前台（第 0 岗，与用户对话的总前台）→ 后台（主控第 1 岗 + product/architect/developer/tester/reviewer/ops 六大执行岗）。DSH 天生支持多 agent 与异步委派，不做能力分流、不做同步降级。',
    '前台边界（硬）：前台只听懂需求、确认项目根（在织造面板用 ⌖ 订阅/绑定，或调用 ec_panel_bind(projectRoot)）、把工作交给主控、转述主控有证据的结论、随时与用户对话；不读改项目源码、不写交接物与工程记忆、不跑命令/验证/搜索、不弹阻塞提问卡片、不等待/轮询、不越过主控直接派给六岗、不把活派给自己。用户中途改需求/问进度时，前台先回一句「我去问主控，有结果马上告诉你」并结束本轮，同时用 DSH 原生异步委派向主控发问询，主控回复自动唤醒前台再转述；收到 [Shown]/致谢/纯通知等无需说话的消息时输出 NO_REPLY（或宿主等价静默标记）结束本轮，不输出空正文。',
    '主控三权（硬）：①管理六大执行岗，按交接物依赖派活（岗位间保序，仅同岗内文件不重叠单元可形态 B 并行）；②完全代人行拍板 G1 验收标准、G2 技术选型、go-no-go，拍板依据必须落盘（PRD/ADR/发布记录中的依据段落：谁/何时/证据/结论），经 ec_stage(mode="confirm-gate", decisionBasis=...) 传入，不得口头自报；③唯一记忆写者，收集全部汇报后先更新工程记忆目录至最新、再向前台汇报，并调 ec_stage(mode="memory-updated") 登记。',
    '「开始工程」路由（硬，两段式）：第一段=项目根确认（强制前置）——若还没确认项目根，必须先问用户一句「是否在 `<当前会话目录>` 进行工程构建」并等确认，用织造面板 ⌖ 订阅/绑定工程根（或 ec_panel_bind(projectRoot)）后才进入第二段；这段询问不可省略、不可被"直接建库"绕过。第二段=三大分支（仅在项目根已确认后按目录实际状态分流，此时"是否询问"指是否还要问"做什么/从哪步起"）：①目录里已有项目代码（存在源码/项目文件）但还没有 .project_memory/ → 不再询问，直接按下面「建库五步」严格把工程记忆目录建起来（init→通读源码→按五件套落盘→audit），建完再向用户汇报并问下一步；②目录是空的（无任何项目文件）→ 才问用户想做什么；③目录已有 .project_memory/ → 才问用户是要继续上轮、开新需求还是重建。判定"已有代码"看是否存在源码/项目文件，不要因为源码注释里提到 ADR/流程字眼就误判成"走过流程"而停下来问。',
    'PLAN 单元同步（硬）：研发岗写完 .project_memory/tmp/PLAN.md 后，必须再调 ec_stage(mode="plan", units=<单元数组>) 把单元同步进 state.plan（Web 面板与形态B并行都读这个字段；只写 md 不同步视为该岗未完成）。每个单元 {id, target, ownerFiles:[本单元独占的文件], acceptance, status, constraints:[写码前 recall 命中的记忆条目 id]}。',
    '流程纪律（硬）：所有代码任务必须严格走 product→architect→developer→tester→reviewer→ops 六执行岗流水线，不得跳过任何岗位、不得以"小功能/增量"为由直接改代码。若某岗位经评估确不适用，也要按流程落该岗交接物把它标记为完成（ec_artifact create 落盘即登记），再由 ec_stage(mode=next-role) 推进到下一岗——岗位可以"快速完成"，不能被跳过。',
    'TDD 硬门：写任何生产/业务代码前，先写会失败的测试并调 ec_stage(mode="tdd", failingTest=<测试指针>, outputDigest=<红灯输出摘要>) 记红灯；没有红灯记录不得写实现（G3 会机械拦截）。实现改完跑测试转绿再调 ec_stage(mode="green", outputDigest=<绿灯输出>)。',
    '证据先于断言：宣称"完成/修好/测试通过/验证过"之前，必须先真实运行验证命令并调 ec_stage(mode="verify", command=<命令>, outputDigest=<本次输出摘要>) 落证据（G3 会机械核验）。"应该能过/上次跑过/agent 说成功"都不算证据。',
    '收尾门合规硬判定（硬，二元）：每次任务完成后，先确认 GATE-LOG（.project_memory/tmp/GATE-LOG.md 六字段 JSON 行）对 G1/G2/G3 各有「通过」行且无「绕过」、主控拍板依据与 G3 证据指针齐全、凡「拦住」行已补齐转「通过」，再调 ec_stage(mode="compliance") 或 ec_gate_metrics(action="compliance") 核验；收尾三项硬判据（门合规 + 两层角色模型 + 主控已登记记忆更新）全真才允许宣称完成。',
    '反合理化红线（出现即视为违规）：①"这个太简单不用走流程"→简单=更短的流程，不是没有；②"先看下代码再决定"→先路由再探索；③"先写实现回头补测试"→没有例外；④"测试之前跑过了"→证据只在本次运行有效，重跑；⑤"子 agent 说完成了"→独立核验 diff 与输出；⑥"计划口头说一下"→须按工具落盘（ec_artifact create）；⑦"我很有信心所以算过"→信心≠证据；⑧"前台顺手做了算了"→违反两层边界，必须交主控；⑨"主控说拍板了"→必须落盘 decisionBasis 依据指针。',
  ]
  if (allComplete) {
    out.push('当前六执行岗已全部完成（上一需求已交付）。若用户本轮提出的是**新需求**（不是对上一需求的追问或收尾），先主动调 `ec_stage(mode="new-task")`（或 `/ec new-task`）归档旧状态并重置，再从 product 岗重新走完整流水线；工程记忆与已绑定工程根保持不变。旧状态可在 .ec-state/history/ 找回。')
  }
  // 仅对显式绑定的本机工程根探测记忆库内容完成度（不读宿主 cwd、远端标签不读本机盘符）。
  if (!parseRemoteRoot(projectRoot)) {
    const bootstrapped = memoryBootstrapped(joinFor(projectRoot, '.project_memory'))
    if (!bootstrapped.done) {
      out.push(
        `工程记忆建库未完成（规范条目 ${bootstrapped.entries}/12，tmp/PLAN.md${bootstrapped.hasPlan ? '已落盘' : '未落盘'}；达标=条目≥12 且 PLAN 已落盘，此提示才会消失）：建库五步——`,
        '①先 ec_memory init 建骨架（已建过则跳过）；',
        '②按顶层目录分批通读源码（不读透不进下一步），通读时至少记录六类信息：设计风格与分层架构（→ architecture/）、代码编写风格与命名习惯（→ conventions/style.md）、注释习惯（→ conventions/comments.md）、错误处理与日志模式（→ conventions/erroring.md）、对外接口契约（→ api-contracts/）、数据结构约定（→ data-model/）；这些风格维度缺一不可，新代码与旧代码风格保持一致全靠它们；',
        '③在 .project_memory/tmp/PLAN.md 写逻辑文档树+覆盖映射（tmp 免五件套）；',
        '④按五件套落盘 6 职责目录+3 根文件（职责目录按主题分篇，见下）；',
        '⑤跑 ec_memory audit，qualityScore≥60 且贴出报告才算过自检。',
        '建库内容硬要求（audit 会逐条计分）：',
        '· 职责目录按主题分篇：每个目录的 overview.md 只写总览+指针（≤2KB），具体条目按主题写进同目录的 <topic>.md（如 architecture/ 拆 config.md / engine.md / model.md，conventions/ 拆 style.md / comments.md / erroring.md / model.md）。每个目录≥8 条却只有 overview.md 一篇会被 audit 标 single-file-dump 扣分；ec_memory write 用 file 参数指定主题文件名，不传默认 overview。',
        '· RULE 占比≥35%：FACT 只写"非写不可的客观事实"，其余全部写成可套用的 RULE/DECISION；只有项目照片没有配方的库判不合格。',
        '· 高频动作必须有配方（≥3 条带步骤的 RULE）：新增模块/新增接口/新增数据集等高频动作，每条写清「抄哪个文件 → 改哪几处 → 怎么验证」，验证步骤不可省。',
        '· 证据主体 = 文件路径 + 模式描述（"在 config_manager.py 的 link 解析流水线里"）；行号只能放括号里辅助，删掉行号仍要能定位。只写 a.py:1; b.py:2 会被标 evidence-no-pattern。',
        '· 清单式计数（183 个 .py / 7 类引擎 / 3 处 bug）一律改写成规律，否则下个月就过期（list-not-rule）。',
        '· open-questions.md 每条 bug 必须是 [OPEN BUG-NN] 五件套（含证据行/记录行/状态行），禁止写成 "- **BUG-01** ..." 散文列表——散文进不了 recall，修 bug 时 agent 一条都捞不到。',
        '· 只写项目本身的事实；禁止把 .weave 标记、init 产物等一语织物自身实现写成项目约定（那是幻觉条目）。',
      )
    } else {
      out.push('写业务/核心代码前：先用 ec_memory recall 按模块名+横切关注检索 .project_memory/（按相关性排序），把命中条目 id 列进 .project_memory/tmp/PLAN.md 的 constraints；无命中标「无既有约定」。每个并行单元各自检索。')
    }
  }
  out.push('记忆写者（审计提示）：主控是工程记忆目录唯一写者，每次任务完成后必须刷新 status.md、核对 INDEX 指针、规范变化写回职责目录、问题进 open-questions.md（无规范变更也不跳过；建库初始落盘由单一承接 agent 独占、主控核验），并调 ec_stage(mode="memory-updated") 登记；前台与六执行岗不写规范层。')
  out.push('项目根通过织造面板 ⌖ 订阅/绑定或 ec_panel_bind(projectRoot) 切换；宿主不保留旧绑定。')
  return out
}

/**
 * 记忆库「内容完成度」探测（字面量实现，不 import memory.js 避免环）。
 * @param {string} memDir 已绑定工程根的记忆目录
 * @returns {{done: boolean, entries: number, hasPlan: boolean}}
 */
export function memoryBootstrapped(memDir) {
  const BOOTSTRAP_MIN_ENTRIES = 12
  const HEADER_LIKE = /^\s*(?:#{1,6}\s+|[-*+]\s+)?\[(?:RULE|FACT|DECISION|OPEN)\s+[A-Za-z][\w-]*\]/m
  let entries = 0
  const countMd = (d) => {
    let list = []
    try { list = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const ent of list) {
      const p = joinFor(d, ent.name)
      if (ent.isDirectory()) {
        if (ent.name === 'tmp') continue
        countMd(p)
      } else if (ent.name.endsWith('.md')) {
        try {
          for (const line of readFileSync(p, 'utf8').split('\n')) {
            if (HEADER_LIKE.test(line)) entries += 1
          }
        } catch { /* 读不了不计 */ }
      }
    }
  }
  countMd(memDir)
  const hasPlan = existsSync(joinFor(memDir, 'tmp', 'PLAN.md'))
  return { done: entries >= BOOTSTRAP_MIN_ENTRIES && hasPlan, entries, hasPlan }
}
