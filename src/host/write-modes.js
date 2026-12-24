/**
 * write-modes.js —— 写模式集合单一真相源（tools / command / panel-hooks 共用）。
 *
 * 注意：'init-state' 属于 ec_stage 的写模式（会原子创建 <root>/.ec-state/state.json），
 * 但它是「无绑定先初始化」入口，只过 HOST_CWD_WRITE_BLOCKED，不过 PANEL_NOT_BOUND：
 * tools.js 用独立守卫分支处理它，其余写模式仍走 guardWrite。
 */

/** ec_stage 写模式集合（含 init-state）。 */
export const STAGE_WRITE_MODES = Object.freeze(new Set([
  'init-state', 'confirm-gate', 'new-task', 'tdd', 'green', 'verify', 'plan', 'memory-updated', 'go-no-go', 'role',
]))

/** 不经 PANEL_NOT_BOUND 的特殊初始化模式。 */
export const STAGE_INIT_MODE = 'init-state'

/** ec_memory 写动作集合。 */
export const MEMORY_WRITE_ACTIONS = Object.freeze(new Set(['init', 'write', 'patch']))

/** ec_artifact 写动作集合（validate 只读，不登记指针）。 */
export const ARTIFACT_WRITE_ACTIONS = Object.freeze(new Set(['create']))

/** ec_gate_metrics 写动作集合。 */
export const METRICS_WRITE_ACTIONS = Object.freeze(new Set(['record']))

/** /ec 写子命令集合。 */
export const COMMAND_WRITE_SUBCOMMANDS = Object.freeze(new Set([
  'new-task', 'tdd', 'green', 'verify', 'plan', 'gate', 'memory-updated', 'go-no-go', 'role',
]))
