/**
 * app.js —— 贪吃蛇 Web Demo（零外部依赖，原生 Canvas + ES2020）。
 * 逻辑层暴露到 globalThis.SnakeDemo，便于在无浏览器环境下直接单元测试；
 * 视图层仅在存在 document 时初始化，保证 Node 下可 node --check 与导入测试。
 */
;(function () {
  'use strict'

  /** 棋盘格数（20×20）与单格像素。 */
  const GRID_SIZE = 20
  const CELL_SIZE = 20
  /** 每步推进间隔（毫秒）。 */
  const TICK_MS = 120

  /** 四个合法方向向量。 */
  const DIRECTIONS = Object.freeze({
    UP: Object.freeze({ x: 0, y: -1 }),
    DOWN: Object.freeze({ x: 0, y: 1 }),
    LEFT: Object.freeze({ x: -1, y: 0 }),
    RIGHT: Object.freeze({ x: 1, y: 0 }),
  })
  /** 按键到方向的映射（方向键 + WASD）。 */
  const KEY_TO_DIRECTION = Object.freeze({
    ArrowUp: 'UP', ArrowDown: 'DOWN', ArrowLeft: 'LEFT', ArrowRight: 'RIGHT',
    w: 'UP', s: 'DOWN', a: 'LEFT', d: 'RIGHT',
    W: 'UP', S: 'DOWN', A: 'LEFT', D: 'RIGHT',
  })

  /** 判断两个方向是否相反（防止 180 度调头直接撞自身）。 */
  function isOpposite(a, b) {
    const va = DIRECTIONS[a]
    const vb = DIRECTIONS[b]
    return Boolean(va && vb && va.x + vb.x === 0 && va.y + vb.y === 0)
  }

  /** 按行优先找第一个不在蛇身上的空格作为食物；棋盘占满返回 null。 */
  function spawnFood(snake) {
    const occupied = new Set(snake.map((p) => `${p.x},${p.y}`))
    for (let y = 0; y < GRID_SIZE; y += 1) {
      for (let x = 0; x < GRID_SIZE; x += 1) {
        if (!occupied.has(`${x},${y}`)) return { x, y }
      }
    }
    return null
  }

  /** 创建初始游戏状态；overrides 便于确定性地构造单元测试场景。 */
  function createInitialState(overrides = {}) {
    const snake = overrides.snake ?? [
      { x: 9, y: 10 }, { x: 8, y: 10 }, { x: 7, y: 10 },
    ]
    const direction = overrides.direction ?? 'RIGHT'
    return {
      snake: snake.map((p) => ({ x: p.x, y: p.y })),
      direction,
      pendingDirection: direction,
      food: 'food' in overrides ? overrides.food : spawnFood(snake),
      score: overrides.score ?? 0,
      gameOver: overrides.gameOver ?? false,
      won: overrides.won ?? false,
    }
  }

  /** 处理方向输入：拒绝反向、忽略结束态；合法输入写入待生效方向。 */
  function changeDirection(state, next) {
    if (state.gameOver || state.won || !DIRECTIONS[next]) return false
    if (isOpposite(state.direction, next)) return false
    state.pendingDirection = next
    return true
  }

  /** 推进一帧：转向、移动、判定撞墙/撞自身、吃食物计分与生成新食物。 */
  function step(state, options = {}) {
    if (state.gameOver || state.won) return state
    state.direction = state.pendingDirection || state.direction
    const vec = DIRECTIONS[state.direction]
    const head = state.snake[0]
    const next = { x: head.x + vec.x, y: head.y + vec.y }

    // 撞墙：越出 0..GRID_SIZE-1 即结束。
    if (next.x < 0 || next.x >= GRID_SIZE || next.y < 0 || next.y >= GRID_SIZE) {
      state.gameOver = true
      return state
    }
    const targetFood = options.food ?? state.food
    const eating = Boolean(targetFood && next.x === targetFood.x && next.y === targetFood.y)
    // 不吃食物时尾巴会同步移走，因此不把尾格算作障碍。
    const body = eating ? state.snake : state.snake.slice(0, -1)
    if (body.some((seg) => seg.x === next.x && seg.y === next.y)) {
      state.gameOver = true
      return state
    }

    state.snake.unshift(next)
    if (eating) {
      state.score += 10
      state.food = options.nextFood ?? spawnFood(state.snake)
      if (!state.food) state.won = true
    } else {
      state.snake.pop()
    }
    return state
  }

  /** 重开：返回一份全新的初始状态。 */
  function reset() {
    return createInitialState()
  }

  // 暴露纯逻辑 API（无浏览器时也可导入进行单元测试）。
  globalThis.SnakeDemo = Object.freeze({
    GRID_SIZE, CELL_SIZE, TICK_MS, DIRECTIONS, KEY_TO_DIRECTION,
    isOpposite, spawnFood, createInitialState, changeDirection, step, reset,
  })

  // 以下为浏览器视图层；Node 环境无 document 时直接跳过。
  if (typeof document === 'undefined') return

  const canvas = document.getElementById('board')
  const ctx = canvas.getContext('2d')
  const scoreEl = document.getElementById('score')
  const statusEl = document.getElementById('status')
  const restartBtn = document.getElementById('restart')
  canvas.width = GRID_SIZE * CELL_SIZE
  canvas.height = GRID_SIZE * CELL_SIZE
  let state = reset()
  let timer = null

  /** 绘制一帧棋盘：背景网格、食物、蛇身与蛇头。 */
  function draw() {
    ctx.fillStyle = '#111827'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.strokeStyle = '#1f2937'
    ctx.lineWidth = 1
    for (let i = 1; i < GRID_SIZE; i += 1) {
      ctx.beginPath()
      ctx.moveTo(i * CELL_SIZE, 0)
      ctx.lineTo(i * CELL_SIZE, canvas.height)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(0, i * CELL_SIZE)
      ctx.lineTo(canvas.width, i * CELL_SIZE)
      ctx.stroke()
    }
    if (state.food) {
      ctx.fillStyle = '#f87171'
      ctx.beginPath()
      ctx.arc(
        state.food.x * CELL_SIZE + CELL_SIZE / 2,
        state.food.y * CELL_SIZE + CELL_SIZE / 2,
        CELL_SIZE * 0.36, 0, Math.PI * 2,
      )
      ctx.fill()
    }
    state.snake.forEach((seg, idx) => {
      ctx.fillStyle = idx === 0 ? '#34d399' : '#10b981'
      ctx.fillRect(seg.x * CELL_SIZE + 1, seg.y * CELL_SIZE + 1, CELL_SIZE - 2, CELL_SIZE - 2)
    })
    scoreEl.textContent = String(state.score)
    statusEl.textContent = state.won
      ? '恭喜通关！'
      : state.gameOver
        ? '游戏结束！按 R 或点击「重新开始」'
        : '方向键 / WASD 控制，避开墙壁与自身'
  }

  /** 推进一帧并重绘；结束时停止计时器。 */
  function tick() {
    step(state)
    if (state.gameOver || state.won) {
      clearInterval(timer)
      timer = null
    }
    draw()
  }

  /** 重新开始：重置状态、重绘并恢复计时器。 */
  function restart() {
    if (timer) clearInterval(timer)
    state = reset()
    timer = setInterval(tick, TICK_MS)
    draw()
  }

  // 键盘控制：方向键与 WASD 转向，R 重开；方向键阻止页面滚动。
  document.addEventListener('keydown', (e) => {
    if (e.key === 'r' || e.key === 'R') { restart(); return }
    const dir = KEY_TO_DIRECTION[e.key]
    if (!dir) return
    if (e.key.startsWith('Arrow')) e.preventDefault()
    changeDirection(state, dir)
  })
  restartBtn.addEventListener('click', restart)
  restart()
})()
