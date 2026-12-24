/**
 * tests/rules.test.js —— rules.js 纯函数的 node:test 单测。
 * 固定两层八角色、主控拍板并落盘依据、收尾门合规二元判定。
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { checkGate, nextRole, gatesBetween, gateComplianceOf, ROLE_TIERS, DEFAULT_PIPELINE } from '../src/host/rules.js'

/** 门规则表（与 DEFAULT_GATES 默认值一致）。 */
const RULES = {
  G1: { requiredArtifacts: ['prd'], requireUserConfirm: false, requireEvidence: false },
  G2: { requiredArtifacts: ['adr', 'contract'], requireUserConfirm: false, requireEvidence: false },
  G3: { requiredArtifacts: [], requireUserConfirm: false, requireEvidence: true },
}

/** 造一个最小 EcState；overrides 只覆盖顶层字段。 */
function makeState(over = {}) {
  return {
    version: 1,
    projectRoot: 'E:/demo',
    stage: 'requirements',
    roleModel: 'two-tier',
    gateAuthority: 'controller',
    decisionBasis: { G1: null, G2: null, goNoGo: null },
    memoryUpdatedByController: false,
    gateCompliance: null,
    gates: {
      G1: { passed: false, confirmedBy: 'controller', at: null, evidence: null },
      G2: { passed: false, confirmedBy: 'controller', at: null, evidence: null },
      G3: { passed: false, confirmedBy: 'agent', at: null, evidence: null },
    },
    artifacts: {
      prd: null, adr: null, contract: null, plan: null, progress: null,
      brief: null, release: null, testReport: null, findings: null,
    },
    plan: [],
    tdd: { redRecorded: true, failingTest: 'test/x.test.js', redAt: 1, greenAt: 2 },
    verification: { checks: [{ command: 'node --test', outputDigest: 'pass', at: 1 }] },
    pipeline: { role: null, status: 'pending', handoffs: {} },
    releaseDecision: null,
    metrics: { lastGate: null, blockCount: 0 },
    updatedAt: 0,
    ...over,
  }
}

function withArtifacts(keys, gatePatch = {}, extra = {}) {
  const artifacts = makeState().artifacts
  for (const k of keys) artifacts[k] = `E:/demo/${k.toUpperCase()}.md`
  const state = makeState({ artifacts, ...extra })
  state.gates = { ...state.gates, ...gatePatch }
  return state
}

const BASIS = { G1: 'PRD.md §验收标准', G2: 'ADR.md §选型', goNoGo: 'RELEASE.md §发布检查' }

describe('checkGate · 三门判定', () => {
  test('G1 缺 PRD → MISSING_ARTIFACT', () => {
    const r = checkGate('G1', makeState(), RULES.G1)
    assert.equal(r.ok, false)
    assert.equal(r.error.code, 'MISSING_ARTIFACT')
    assert.deepEqual(r.error.details.missingArtifacts, ['prd'])
  })

  test('G1 有 PRD 但主控未拍板 → NOT_CONTROLLER_CONFIRMED', () => {
    const r = checkGate('G1', withArtifacts(['prd']), RULES.G1)
    assert.equal(r.ok, false)
    assert.equal(r.error.code, 'NOT_CONTROLLER_CONFIRMED')
  })

  test('G1 主控拍板但缺 decisionBasis → NO_DECISION_BASIS', () => {
    const s = withArtifacts(['prd'], {
      G1: { passed: true, confirmedBy: 'controller', at: 1, evidence: null },
    })
    assert.equal(checkGate('G1', s, RULES.G1).error.code, 'NO_DECISION_BASIS')
  })

  test('G1 有 PRD 且主控已拍板并落盘依据 → ok', () => {
    const s = withArtifacts(['prd'], {
      G1: { passed: true, confirmedBy: 'controller', at: 1, evidence: null },
    }, { decisionBasis: BASIS })
    assert.deepEqual(checkGate('G1', s, RULES.G1), { ok: true })
  })

  test('G2 只有 PRD → MISSING_ARTIFACT，缺 adr 与 contract', () => {
    const r = checkGate('G2', withArtifacts(['prd']), RULES.G2)
    assert.equal(r.ok, false)
    assert.equal(r.error.code, 'MISSING_ARTIFACT')
    assert.deepEqual(r.error.details.missingArtifacts, ['adr', 'contract'])
  })

  test('G2 交接物齐但主控未拍板 → NOT_CONTROLLER_CONFIRMED', () => {
    const r = checkGate('G2', withArtifacts(['adr', 'contract']), RULES.G2)
    assert.equal(r.ok, false)
    assert.equal(r.error.code, 'NOT_CONTROLLER_CONFIRMED')
  })

  test('G3 无证据 → NO_EVIDENCE', () => {
    const s = withArtifacts([], {
      G3: { passed: true, confirmedBy: 'agent', at: 1, evidence: null },
    })
    assert.equal(checkGate('G3', s, RULES.G3).error.code, 'NO_EVIDENCE')
  })

  test('G3 有证据且通过 → ok', () => {
    const s = withArtifacts([], {
      G3: { passed: true, confirmedBy: 'agent', at: 1, evidence: 'node --test: 12 pass' },
    })
    assert.deepEqual(checkGate('G3', s, RULES.G3), { ok: true })
  })

  test('gateAuthority=user 时须人确认 → NOT_USER_CONFIRMED', () => {
    const s = withArtifacts(['prd'], {}, { gateAuthority: 'user' })
    assert.equal(checkGate('G1', s, { ...RULES.G1, requireUserConfirm: true }).error.code, 'NOT_USER_CONFIRMED')
  })

  test('未知门 id → INVALID_INPUT', () => {
    assert.equal(checkGate('G9', makeState(), RULES.G1).error.code, 'INVALID_INPUT')
  })
})

describe('ROLE_TIERS · 两层八角色', () => {
  test('固定前台 → 主控 + 六执行岗', () => {
    assert.equal(ROLE_TIERS.frontDesk, 'front-desk')
    assert.equal(ROLE_TIERS.controller, 'controller')
    assert.deepEqual([...ROLE_TIERS.execution], ['product', 'architect', 'developer', 'tester', 'reviewer', 'ops'])
  })
})

describe('nextRole · 六执行岗推进', () => {
  test('DEFAULT_PIPELINE 顺序', () => {
    assert.deepEqual(DEFAULT_PIPELINE.map((e) => e.role), [...ROLE_TIERS.execution])
  })
  test('全空 → product', () => assert.deepEqual(nextRole(makeState()), { role: 'product' }))
  test('PRD 落盘 → architect', () => assert.deepEqual(nextRole(withArtifacts(['prd'])), { role: 'architect' }))
  test('PRD+ADR 缺 contract → blockedBy=contract', () =>
    assert.deepEqual(nextRole(withArtifacts(['prd', 'adr'])), { role: null, blockedBy: 'contract' }))
  test('PRD+ADR+CONTRACT → developer', () =>
    assert.deepEqual(nextRole(withArtifacts(['prd', 'adr', 'contract'])), { role: 'developer' }))
  test('再落 PLAN → tester', () =>
    assert.deepEqual(nextRole(withArtifacts(['prd', 'adr', 'contract', 'plan'])), { role: 'tester' }))
  test('再落 TEST-REPORT → reviewer', () =>
    assert.deepEqual(nextRole(withArtifacts(['prd', 'adr', 'contract', 'plan', 'testReport'])), { role: 'reviewer' }))
  test('再落 BRIEF+FINDINGS → ops', () =>
    assert.deepEqual(nextRole(withArtifacts(['prd', 'adr', 'contract', 'plan', 'testReport', 'brief', 'findings'])), { role: 'ops' }))
  test('全部交接物齐 → all-complete', () =>
    assert.deepEqual(nextRole(withArtifacts([...Object.keys(makeState().artifacts)])), { role: null, blockedBy: 'all-complete' }))
})

describe('gateComplianceOf · 收尾门合规硬判定', () => {
  const log = [
    { gate: 'G1', outcome: '通过' },
    { gate: 'G2', outcome: '通过' },
    { gate: 'G3', outcome: '通过' },
  ]
  const readyState = () => withArtifacts(['prd', 'adr', 'contract', 'plan', 'testReport', 'brief', 'findings', 'release'], {
    G1: { passed: true, confirmedBy: 'controller', at: 1, evidence: null },
    G2: { passed: true, confirmedBy: 'controller', at: 2, evidence: null },
    G3: { passed: true, confirmedBy: 'agent', at: 3, evidence: 'node --test :: 12 pass' },
  }, {
    decisionBasis: BASIS, memoryUpdatedByController: true, releaseDecision: 'go',
    plan: [{ id: 'P1', target: '示例单元', ownerFiles: ['a.js'], acceptance: 'ok', status: 'done', constraints: [] }],
  })

  test('全真 → passed=true', () => {
    const r = gateComplianceOf(readyState(), log)
    assert.equal(r.passed, true)
    assert.deepEqual(r.missing, [])
  })

  test('缺 GATE-LOG 行 → 不通过', () => {
    const r = gateComplianceOf(readyState(), log.slice(1))
    assert.equal(r.passed, false)
    assert.ok(r.missing.some((m) => m.includes('G1')))
  })

  test('存在绕过行 → 不通过', () => {
    const r = gateComplianceOf(readyState(), [...log, { gate: 'G2', outcome: '绕过' }])
    assert.equal(r.passed, false)
  })

  test('拦住行未闭合 → 不通过', () => {
    const r = gateComplianceOf(readyState(), [...log, { gate: 'G3', outcome: '拦住' }])
    assert.equal(r.passed, false)
    assert.ok(r.missing.some((m) => m.includes('未闭合')))
  })

  test('拦住后有同门通过行 → 闭合', () => {
    const r = gateComplianceOf(readyState(), [...log, { gate: 'G3', outcome: '拦住' }, { gate: 'G3', outcome: '通过' }])
    assert.equal(r.passed, true)
  })

  test('主控未登记记忆更新 → 不通过', () => {
    const s = readyState(); s.memoryUpdatedByController = false
    assert.equal(gateComplianceOf(s, log).passed, false)
  })

  test('缺主控拍板依据指针 → 不通过', () => {
    const s = readyState(); s.decisionBasis.G2 = null
    assert.equal(gateComplianceOf(s, log).passed, false)
  })

  test('PLAN.md 已登记但 state.plan 为空 → 不通过（防只写 md 不同步）', () => {
    const s = readyState(); s.plan = []
    const r = gateComplianceOf(s, log)
    assert.equal(r.passed, false)
    assert.ok(r.missing.some((m) => m.includes('state.plan 为空')))
  })
})

describe('gatesBetween · 门区间边界', () => {
  test('同阶段 → []', () => assert.deepEqual(gatesBetween('requirements', 'requirements'), []))
  test('requirements→design → [G1]', () => assert.deepEqual(gatesBetween('requirements', 'design'), ['G1']))
  test('requirements→coding → [G1,G2]', () => assert.deepEqual(gatesBetween('requirements', 'coding'), ['G1', 'G2']))
  test('requirements→testing → [G1,G2,G3]', () => assert.deepEqual(gatesBetween('requirements', 'testing'), ['G1', 'G2', 'G3']))
  test('coding→testing → [G3]', () => assert.deepEqual(gatesBetween('coding', 'testing'), ['G3']))
  test('testing→release → []', () => assert.deepEqual(gatesBetween('testing', 'release'), []))
  test('倒退 coding→requirements → []', () => assert.deepEqual(gatesBetween('coding', 'requirements'), []))
  test('未知阶段 → []', () => assert.deepEqual(gatesBetween('bogus', 'testing'), []))
})
