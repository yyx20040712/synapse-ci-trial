/**
 * 历史 e2e 串行 runner 的四条负控（t4a-replan §B「小入口确实能报错」/ ③-B）：
 * ① 污染父环境（含 SYNAPSE_BUILD_HISTORY_ISOLATION=1）不能进入常规 build 子环境；
 * ② 占用建包根放哨兵文件→调用后原物不变且零 build；
 * ③ 子进程返回 23→runner 退出 23（外层失败不盖 0）；
 * ④ 有效账本副本删某 passed 题 ok 行（留 attempt 与 app-exit）→逐题首窗判据红。
 *
 * 只用注入缝（fs/spawnSync/roundFactory）与无窗假数据，不对宿主 PID 发信号、
 * 不触真实构建与真窗；④C 记账表征例外用真实临时目录承载回执落盘（用毕即删，
 * 不触构建/真窗/宿主 PID）。实现=tests/utils/history-e2e-runner-core.mjs＋
 * history-e2e-judge.mjs（seam 仅供本件；生产入口 scripts/run-history-e2e.mjs
 * 不传 deps）。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 as winPath } from 'node:path'
import { planCells, runHistoryE2E } from '../../utils/history-e2e-runner-core.mjs'
import type { HistoryE2ECellEvidenceContext } from '../../utils/history-e2e-runner-core.mjs'
import { judgeHistoryCell } from '../../utils/history-e2e-judge.mjs'
import { makeCellEvidenceCollector, recordNotRunCells } from '../../../scripts/run-history-e2e.mjs'
import type { CellEvidenceRequest } from '../../../scripts/run-history-e2e.mjs'

const RUN_ID = '3f2504e0-4f89-11d3-9a0c-0305e82c3301'
const LEDGER_RUN = 'lr-fakerun'
const W5_BASENAME = 'w5-topic-finalize-isolation.spec.ts'
const W5_SPEC = `tests/e2e/${W5_BASENAME}`
const ISO_TITLE = 'W5 隔离真实入口全局定稿：清两侧零新 SQL、逐篇不清、失败可显式重试'
const REG_TITLE_A = 'W5 常规 reader 档真实窗口：原保存链真实执行、无 W5 文案与隔离命令'
const REG_TITLE_B = 'W5 常规 off 档真实窗口：原保存链真实执行、无 W5 文案与隔离命令'

/** 注入缝共享态（假 fs 的内存面＋捕获的 spawn 调用） */
interface FakeState {
  files: Map<string, string>
  spawnCalls: Array<{ cmd: string; args: string[]; env: Record<string, string | undefined> }>
  buildOkStatus: number
  pwStatusByIndex: number[]
}

type FsLike = {
  mkdirSync(path: string, opts?: unknown): void
  existsSync(path: string): boolean
  writeFileSync(path: string, data: string): void
  readFileSync(path: string): string
}

function base64Of(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf-8').toString('base64')
}

interface AuditLike {
  schema: string
  caseId: string
  retry: number
  sealed: boolean
  violations: unknown[]
  attempts: unknown[]
}

function auditAttachment(caseId: string, launchId: string, patch: Partial<AuditLike> = {}): unknown {
  const audit: AuditLike = {
    schema: 't3-case-audit/1',
    caseId,
    retry: 0,
    sealed: true,
    violations: [],
    attempts: launchId === ''
      ? []
      : [{ channel: 't2', runId: 'g0-slot', attemptId: `att-${launchId}`, exit: { code: 0, signal: null }, sealed: true, nativeCalls: 0, ledgerRunId: LEDGER_RUN, launchId, attempt: 1 }]
  }
  return {
    name: 't3-case-audit',
    contentType: 'application/json',
    body: base64Of({ ...audit, ...patch })
  }
}

/** 真实双层形状（t3-rw smoke.json 实证）：聚合 tests[].status=expected/skipped，
 *  终态 results[].status=passed/skipped＋retry=0。 */
function specOf(id: string, title: string, tags: string[], resultStatus: 'passed' | 'skipped', launchId: string, auditPatch: Partial<AuditLike> = {}): unknown {
  return {
    title,
    ok: resultStatus === 'passed',
    tags,
    id,
    file: W5_BASENAME,
    line: 1,
    column: 1,
    tests: [{
      timeout: 90000,
      annotations: [],
      expectedStatus: 'passed',
      projectId: 'app',
      projectName: 'app',
      status: resultStatus === 'passed' ? 'expected' : 'skipped',
      results: [{
        workerIndex: 0,
        parallelIndex: 0,
        status: resultStatus,
        duration: 1,
        retry: 0,
        startTime: '2026-12-05T00:00:00.000Z',
        annotations: [],
        attachments: [auditAttachment(id, launchId, auditPatch)],
        stdout: [],
        stderr: [],
        errors: []
      }]
    }]
  }
}

function reportOf(projectOutputDir: string, phase: 'isolation' | 'regular', skippedAuditPatch: Partial<AuditLike> = {}): unknown {
  const specs = phase === 'isolation'
    ? [specOf('case-iso', ISO_TITLE, ['history-isolation'], 'passed', 'w1-L1'), specOf('case-reg-a', REG_TITLE_A, ['history-regular'], 'skipped', '', skippedAuditPatch), specOf('case-reg-b', REG_TITLE_B, ['history-regular'], 'skipped', '')]
    : [specOf('case-iso', ISO_TITLE, ['history-isolation'], 'skipped', ''), specOf('case-reg-a', REG_TITLE_A, ['history-regular'], 'passed', 'w1-L2'), specOf('case-reg-b', REG_TITLE_B, ['history-regular'], 'passed', 'w1-L3')]
  return {
    config: { rootDir: '/repo/tests/e2e', projects: [{ name: 'app', outputDir: projectOutputDir }, { name: 'probe', outputDir: projectOutputDir }] },
    suites: [{ title: W5_BASENAME, file: W5_BASENAME, column: 0, line: 0, specs }],
    errors: [],
    stats: {}
  }
}

/** flaky 形状（真重试）：两条 result（retry 0 failed/retry 1 passed）＋聚合 flaky。 */
function flakyReportOf(projectOutputDir: string): unknown {
  const passed = specOf('case-iso', ISO_TITLE, ['history-isolation'], 'passed', 'w1-L1') as {
    tests: Array<{ status: string; results: Array<Record<string, unknown>> }>
  }
  const test = passed.tests[0]
  if (test === undefined) throw new Error('fixture 内部错误')
  const second = JSON.parse(JSON.stringify(test.results[0])) as Record<string, unknown>
  second.retry = 1
  test.results = [{ status: 'failed', retry: 0 }, second]
  test.status = 'flaky'
  return {
    config: { rootDir: '/repo/tests/e2e', projects: [{ name: 'app', outputDir: projectOutputDir }, { name: 'probe', outputDir: projectOutputDir }] },
    suites: [{ title: W5_BASENAME, file: W5_BASENAME, column: 0, line: 0, specs: [passed] }],
    errors: [],
    stats: {}
  }
}

function ledgerLine(extra: Record<string, unknown>): string {
  return `${JSON.stringify({ schema: 'x', writtenAt: '2026-12-05T00:00:00.000Z', runId: LEDGER_RUN, groupPhase: 'w5', ...extra })}\n`
}

function ledgerRawOf(phase: 'isolation' | 'regular', withOk: boolean): string {
  const launchIds = phase === 'isolation' ? ['w1-L1'] : ['w1-L2', 'w1-L3']
  const lines: string[] = []
  for (const launchId of launchIds) {
    lines.push(ledgerLine({ schema: 'synapse-launch-attempt/1', launchId, attempt: 1, tMonoMs: 1 }))
    if (withOk) lines.push(ledgerLine({ schema: 'synapse-launch-outcome/1', launchId, attempt: 1, outcome: 'ok', pid: 1, durationMs: 5 }))
    lines.push(ledgerLine({ schema: 'synapse-launch-outcome/1', launchId, attempt: 1, outcome: 'app-exit', pid: 1, durationMs: null, phase: 'close', exit: { code: 0, signal: null } }))
  }
  return lines.join('')
}

const ROUND_SUMMARY_OK = { complete: true, attempts: 1, reasons: [], runId: LEDGER_RUN, status: 'ok', mode: 'execute', missingOutcome: [], missingExitEvidence: [] }
const SCAN_OK = { judgeable: true, reasons: [], attemptsCount: 1, missingOutcome: [], missingExitEvidence: [] }

/** 路径形态归一化（win32 反斜杠 → 正斜杠）——runner-core 以 node:path 拼路径，
 *  Windows CI 上 join 产物含 `\`；本表键与断言字面量统一为正斜杠形态再比对
 *  （PR #6 CI 首跑实据：mock 以正斜杠字面量 includes 判定，win32 全红）。 */
function normPath(p: string): string {
  return p.split('\\').join('/')
}

/** 假 fs：按路径查表；mkdirSync 对建包根可抛 EEXIST */
function fakeFs(state: FakeState, occupiedRoot: string | null): FsLike {
  return {
    mkdirSync(path) {
      if (occupiedRoot !== null && normPath(path) === normPath(occupiedRoot)) {
        const e = new Error('EEXIST') as NodeJS.ErrnoException
        e.code = 'EEXIST'
        throw e
      }
    },
    existsSync(path) {
      // mock 的构建产物布局与 electron.vite.config.ts 实际产物一致：preload
      // 输出 index.cjs（entryFileNames '[name].cjs'）——与 BUILD_ENTRIES 同一
      // 事实来源；③真窗验收 B 首跑曾以 index.js 双双同错（见该批提交说明）
      const n = normPath(path)
      if (n.includes('main/index.js') || n.includes('preload/index.cjs') || n.includes('renderer/index.html')) return true
      return state.files.has(n)
    },
    writeFileSync(path, data) {
      state.files.set(normPath(path), data)
    },
    readFileSync(path) {
      const content = state.files.get(normPath(path))
      if (content === undefined) throw new Error(`fake fs: missing ${path}`)
      return content
    }
  }
}

/** 外部父轮收口夹具：RoundSummaryInput 快照（reporter exit 摘要步落盘的活观测
 *  形状——records 与 pw.json 夹具同构；PW_RUN_STAMP=父层预置值透传）。 */
function roundSummaryInputFixture(phase: 'isolation' | 'regular'): Record<string, unknown> {
  const mk = (testId: string, retry: number, status: string) => ({
    runId: LEDGER_RUN,
    platform: 'linux',
    group: `history-w5-${phase}`,
    project: 'app',
    testId,
    titlePath: [testId],
    file: W5_SPEC,
    repeatEachIndex: 0,
    retry,
    expectedStatus: 'passed',
    status,
    error: null,
    errors: [],
    steps: [],
    attachments: []
  })
  return {
    sawTestEnd: true,
    runId: LEDGER_RUN,
    platform: 'linux',
    pwRunStamp: `${RUN_ID}-w5-${phase}`,
    groups: [`history-w5-${phase}`],
    cliStatus: 'passed',
    // 陈旧子侧观测值（父层收口必须覆盖：cliExitCode→0、roundEndExitCode→
    // round-end.json 的 0、launchDir→本格轮目录——否则断言必红）
    cliExitCode: 77,
    roundEndExitCode: 88,
    records: phase === 'isolation'
      ? [mk('case-iso', 0, 'passed'), mk('case-reg-a', 0, 'skipped'), mk('case-reg-b', 0, 'skipped')]
      : [mk('case-iso', 0, 'skipped'), mk('case-reg-a', 0, 'passed'), mk('case-reg-b', 0, 'passed')],
    collectedCaseKeys: ['app|case-iso|0', 'app|case-reg-a|0', 'app|case-reg-b|0'],
    launchDir: '/stale/launch-dir-not-this-cell',
    firstFailures: { expected: 1, archived: 1, attachmentBytes: 10, capBytes: 262144, archivePath: null, archiveErrors: [] }
  }
}

/** 预置一轮 w5 两格的假证据（pw.json＋账本＋round-end）＋全绿的假子进程 */
function fakeDeps(state: FakeState, opts: { occupiedRoot?: string; withOk?: boolean; snapshotRaw?: string | null } = {}) {
  const occupiedRoot = opts.occupiedRoot ?? null
  const withOk = opts.withOk ?? true
  for (const phase of ['isolation', 'regular'] as const) {
    const evidenceDir = `/repo/test-results/history-e2e/${RUN_ID}/w5-${phase}`
    const leaf = `/repo/test-results/run-${RUN_ID}-w5-${phase}`
    state.files.set(`${evidenceDir}/pw.json`, JSON.stringify(reportOf(leaf, phase)))
    state.files.set(`${evidenceDir}/launch-attempts.jsonl`, ledgerRawOf(phase, withOk))
  }
  // 输入快照：默认种子；null=不种子（缺失负控）；字符串=原样覆盖（runId 不符负控）
  const snapshotRaw = opts.snapshotRaw === undefined ? JSON.stringify(roundSummaryInputFixture('isolation')) : opts.snapshotRaw
  if (snapshotRaw !== null) {
    state.files.set('/repo/test-results/round-summary-input-latest.json', snapshotRaw)
  }
  return {
    fs: fakeFs(state, occupiedRoot),
    spawnSync(cmd: string, args: string[], opts: { env?: Record<string, string | undefined> }) {
      state.spawnCalls.push({ cmd, args, env: opts.env ?? {} })
      const isPw = args.includes('test')
      const status = isPw ? (state.pwStatusByIndex.shift() ?? 0) : state.buildOkStatus
      return { status, signal: null }
    },
    roundFactory({ label }: { label: string }) {
      const phase = label.endsWith('regular') ? 'regular' : 'isolation'
      const dir = `/repo/test-results/history-e2e/${RUN_ID}/w5-${phase}`
      return {
        runId: () => LEDGER_RUN,
        dir,
        attemptsPath: `${dir}/launch-attempts.jsonl`,
        // 如实落盘 extra（含 exitCode——真实 endRound 同形；失败格种子随之正确）
        endRound(status: string, extra: Record<string, unknown> = {}) {
          state.files.set(`${dir}/round-end.json`, JSON.stringify({ schema: 'synapse-launch-round/1', phase: 'end', runId: LEDGER_RUN, status, endedAt: '2026-12-05T00:00:00.000Z', ...extra }))
          return { ok: true }
        }
      }
    },
    summarizeRound: () => ROUND_SUMMARY_OK,
    scanLedger: () => SCAN_OK,
    writeRoundSummaryFileSync(path: string, summary: unknown) {
      // 键形态归一化与 fakeFs 同口径（win32 join 产物反斜杠→正斜杠表键）
      state.files.set(normPath(path), JSON.stringify(summary, null, 2))
    },
    makeRunId: () => RUN_ID
  }
}

function freshState(): FakeState {
  return { files: new Map(), spawnCalls: [], buildOkStatus: 0, pwStatusByIndex: [] }
}

/** ① 污染父环境不能进入常规 build 子环境；隔离 build 才带隔离开关 */
describe('history-e2e-runner 四条负控', () => {
  it('①污染父环境（含 SYNAPSE_BUILD_HISTORY_ISOLATION=1）不能进入常规 build 子环境', async () => {
    const state = freshState()
    const polluted = {
      PATH: '/bin',
      HOME: '/home/x',
      SYNAPSE_BUILD_HISTORY_ISOLATION: '1',
      SYNAPSE_W5_ISOLATION_E2E: '1',
      SYNAPSE_UNDO_ROLLOUT: 'reader',
      SYNAPSE_T3_COST_PROBE: '1',
      SYNAPSE_LAUNCH_LOG_DISABLE: '1',
      CI: '1',
      SYNAPSE_G0_ROOT: '/g0root',
      SYNAPSE_G0_RUN_ID: 'g0run',
      SYNAPSE_G0_NONCE: 'nonce'
    }
    const result = await runHistoryE2E({ groupArg: 'w5', repoRoot: '/repo', env: polluted, platform: 'linux', deps: fakeDeps(state) })
    expect(result.ok, JSON.stringify(result)).toBe(true)
    const builds = state.spawnCalls.filter((c) => c.args.includes('build'))
    expect(builds).toHaveLength(2)
    const isolation = builds.find((c) => normPath(String(c.args[c.args.indexOf('--outDir') + 1])).endsWith('/isolation'))
    const regular = builds.find((c) => normPath(String(c.args[c.args.indexOf('--outDir') + 1])).endsWith('/regular'))
    expect(isolation && regular).toBeTruthy()
    expect(isolation?.env.SYNAPSE_BUILD_HISTORY_ISOLATION).toBe('1')
    for (const build of [isolation, regular]) {
      expect(build?.env.SYNAPSE_W5_ISOLATION_E2E).toBeUndefined()
      expect(build?.env.SYNAPSE_UNDO_ROLLOUT).toBeUndefined()
      expect(build?.env.SYNAPSE_T3_COST_PROBE).toBeUndefined()
      expect(build?.env.SYNAPSE_LAUNCH_LOG_DISABLE).toBeUndefined()
      expect(build?.env.CI).toBeUndefined()
      expect(build?.env.SYNAPSE_G0_ROOT).toBeUndefined()
      expect(build?.env.SYNAPSE_G0_RUN_ID).toBeUndefined()
      expect(build?.env.SYNAPSE_G0_NONCE).toBeUndefined()
      expect(build?.env.PATH).toBe('/bin')
      expect(build?.env.HOME).toBe('/home/x')
    }
    expect(regular?.env.SYNAPSE_BUILD_HISTORY_ISOLATION).toBeUndefined()
    const pws = state.spawnCalls.filter((c) => c.args.includes('test'))
    expect(pws).toHaveLength(2)
  })

  // ③真窗验收 B 首跑实据（20261205-w3-accept-b/01-group-all.log＋ddmin/probe
  // 探针族）：白名单式 cleanEnv（仅 PATH/HOME）使 wrapper 会话的桌面变量
  // （LANG/XDG/GTK 等）丢失，Electron 在 PW 子环境零输出秒退（exitCode=1
  // ≈50ms）；修复=黑名单只剥试验开关面。本例锁合约：桌面变量必须完整进入
  // build 与 PW 子环境（红=白名单削减，绿=黑名单保留）。
  it('①b 桌面/显示/locale 变量进入 build 与 PW 子环境（黑名单只剥试验开关）', async () => {
    const state = freshState()
    const polluted = {
      PATH: '/bin',
      HOME: '/home/x',
      LANG: 'zh_CN.UTF-8',
      LC_CTYPE: 'zh_CN.UTF-8',
      DISPLAY: ':99',
      XAUTHORITY: '/tmp/private.xauth',
      XDG_RUNTIME_DIR: '/run/user/1000',
      XDG_CONFIG_HOME: '/tmp/xdg-config',
      GTK_MODULES: 'canberra-gtk-module',
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/tmp/bus',
      SYNAPSE_BUILD_HISTORY_ISOLATION: '1'
    }
    const result = await runHistoryE2E({ groupArg: 'w5', repoRoot: '/repo', env: polluted, platform: 'linux', deps: fakeDeps(state) })
    expect(result.ok, JSON.stringify(result)).toBe(true)
    const spawns = state.spawnCalls.filter((c) => c.args.includes('build') || c.args.includes('test'))
    expect(spawns.length).toBeGreaterThanOrEqual(3)
    // 隔离 build 由 extra 显式注回隔离开关（唯一合法注入点），循环中豁免
    const isolationBuild = spawns.find((c) => c.args.includes('build') && normPath(String(c.args[c.args.indexOf('--outDir') + 1])).endsWith('/isolation'))
    expect(isolationBuild?.env.SYNAPSE_BUILD_HISTORY_ISOLATION).toBe('1')
    for (const sp of spawns) {
      if (sp === isolationBuild) continue
      expect(sp.env.LANG).toBe('zh_CN.UTF-8')
      expect(sp.env.DISPLAY).toBe(':99')
      expect(sp.env.XAUTHORITY).toBe('/tmp/private.xauth')
      expect(sp.env.XDG_CONFIG_HOME).toBe('/tmp/xdg-config')
      expect(sp.env.GTK_MODULES).toBe('canberra-gtk-module')
      expect(sp.env.DBUS_SESSION_BUS_ADDRESS).toBe('unix:path=/tmp/bus')
      expect(sp.env.SYNAPSE_BUILD_HISTORY_ISOLATION).toBeUndefined()
    }
    const pws = state.spawnCalls.filter((c) => c.args.includes('test'))
    expect(pws).toHaveLength(2)
    for (const pw of pws) {
      expect(pw.env.SYNAPSE_BUILD_HISTORY_ISOLATION).toBeUndefined()
      expect(pw.env.SYNAPSE_W5_ISOLATION_E2E).toBeUndefined()
      expect(pw.env.CI).toBeUndefined()
      expect(pw.env.SYNAPSE_G0_ROOT).toBeUndefined()
      expect(pw.env.SYNAPSE_HISTORY_E2E_RUN_ID).toBe(RUN_ID)
      expect(['w5:isolation', 'w5:regular']).toContain(pw.env.SYNAPSE_HISTORY_E2E_CELL)
    }
  })

  it('②占用建包根（哨兵文件在档）→原物不变且零 build，报根路径', async () => {
    const state = freshState()
    const root = '/repo/.e2e-history-builds'
    state.files.set(`${root}/sentinel.txt`, 'keep-me')
    const deps = fakeDeps(state, { occupiedRoot: root })
    const snapshot = new Map(state.files)
    const result = await runHistoryE2E({ groupArg: 'w5', repoRoot: '/repo', env: { PATH: '/bin', HOME: '/x' }, platform: 'linux', deps })
    expect(result.ok).toBe(false)
    expect(result.code).not.toBe(0)
    expect(result.code).toBe(3)
    // 归一化后比对（win32 下 runner 报路径含反斜杠——同 normPath 口径；
    // 不在 JSON.stringify 产物上做替换：转义会把反斜杠翻倍产生双斜杠假形态）
    expect((result.reasons ?? []).map((r) => normPath(r)).join('\n')).toContain(root)
    expect(state.spawnCalls).toHaveLength(0)
    expect(state.files).toEqual(snapshot)
    expect(state.files.get(`${root}/sentinel.txt`)).toBe('keep-me')
  })

  it('③子进程返回 23→runner 退出 23（外层失败不盖 0）', async () => {
    const state = freshState()
    state.pwStatusByIndex = [23]
    const result = await runHistoryE2E({ groupArg: 'w5', repoRoot: '/repo', env: { PATH: '/bin', HOME: '/x' }, platform: 'linux', deps: fakeDeps(state) })
    expect(result.ok).toBe(false)
    expect(result.code).toBe(23)
    expect(result.cell).toBe('w5:isolation')
    expect(result.childStatus).toBe(23)
    expect(JSON.stringify(result)).toContain('w5-isolation')
  })

  it('④删某 passed 题的 ok 行（留 attempt 与 app-exit）→逐题首窗判据红', async () => {
    const cell = 'w5:isolation'
    const leaf = `/repo/test-results/run-${RUN_ID}-w5-isolation`
    const common = {
      activeCell: cell,
      specFiles: [W5_SPEC],
      report: reportOf(leaf, 'isolation'),
      roundRunId: LEDGER_RUN,
      roundSummary: ROUND_SUMMARY_OK,
      scan: SCAN_OK,
      expectedLeafAbs: leaf,
      caseAudit: true
    }
    const green = judgeHistoryCell({ ...common, ledgerRaw: ledgerRawOf('isolation', true) })
    expect(green.ok, JSON.stringify(green.reasons)).toBe(true)
    // 副本仅删 ok 行：attempt 与 app-exit 两行仍在档
    const mutated = ledgerRawOf('isolation', false)
    expect(mutated).toContain('synapse-launch-attempt/1')
    expect(mutated).toContain('app-exit')
    expect(mutated).not.toContain('"ok"')
    const red = judgeHistoryCell({ ...common, ledgerRaw: mutated })
    expect(red.ok).toBe(false)
    expect(red.reasons.some((r) => r.includes('ok')), JSON.stringify(red.reasons)).toBe(true)
    expect(red.reasons.some((r) => r.includes(ISO_TITLE)), JSON.stringify(red.reasons)).toBe(true)
  })

  it('⑤外层环境半套选择变量（只有 CELL）→零 build 拒绝（入口自生成协议环境）', async () => {
    const state = freshState()
    const env = { PATH: '/bin', HOME: '/x', SYNAPSE_HISTORY_E2E_CELL: 'w5:regular' }
    const result = await runHistoryE2E({ groupArg: 'w5', repoRoot: '/repo', env, platform: 'linux', deps: fakeDeps(state) })
    expect(result.ok).toBe(false)
    expect(result.code).toBe(2)
    expect(JSON.stringify(result.reasons)).toContain('SYNAPSE_HISTORY_E2E_CELL')
    expect(state.spawnCalls).toHaveLength(0)
  })

  it('真实形状绿控：expected 聚合＋passed 终态双层（t3-rw smoke.json 实证形状）判绿', () => {
    const leaf = `/repo/test-results/run-${RUN_ID}-w5-isolation`
    const verdict = judgeHistoryCell({
      activeCell: 'w5:isolation',
      specFiles: [W5_SPEC],
      report: reportOf(leaf, 'isolation'),
      ledgerRaw: ledgerRawOf('isolation', true),
      roundRunId: LEDGER_RUN,
      roundSummary: ROUND_SUMMARY_OK,
      scan: SCAN_OK,
      expectedLeafAbs: leaf,
      caseAudit: true
    })
    expect(verdict.ok, JSON.stringify(verdict.reasons)).toBe(true)
    expect(verdict.titles.run).toEqual([ISO_TITLE])
    expect(verdict.titles.skip).toEqual([REG_TITLE_A, REG_TITLE_B])
  })

  it('finding2 负控：skipped 题审计 caseId 错配判红', () => {
    const leaf = `/repo/test-results/run-${RUN_ID}-w5-isolation`
    const verdict = judgeHistoryCell({
      activeCell: 'w5:isolation',
      specFiles: [W5_SPEC],
      report: reportOf(leaf, 'isolation', { caseId: 'wrong-case' }),
      ledgerRaw: ledgerRawOf('isolation', true),
      roundRunId: LEDGER_RUN,
      roundSummary: ROUND_SUMMARY_OK,
      scan: SCAN_OK,
      expectedLeafAbs: leaf,
      caseAudit: true
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.reasons.some((r) => r.includes('caseId') && r.includes('wrong-case')), JSON.stringify(verdict.reasons)).toBe(true)
  })

  it('finding2 负控：skipped 题审计 retry 错配判红', () => {
    const leaf = `/repo/test-results/run-${RUN_ID}-w5-isolation`
    const verdict = judgeHistoryCell({
      activeCell: 'w5:isolation',
      specFiles: [W5_SPEC],
      report: reportOf(leaf, 'isolation', { retry: 99 }),
      ledgerRaw: ledgerRawOf('isolation', true),
      roundRunId: LEDGER_RUN,
      roundSummary: ROUND_SUMMARY_OK,
      scan: SCAN_OK,
      expectedLeafAbs: leaf,
      caseAudit: true
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.reasons.some((r) => r.includes('retry') && r.includes('99')), JSON.stringify(verdict.reasons)).toBe(true)
  })

  it('finding2 负控：skipped 题审计 sealed=false 判红', () => {
    const leaf = `/repo/test-results/run-${RUN_ID}-w5-isolation`
    const verdict = judgeHistoryCell({
      activeCell: 'w5:isolation',
      specFiles: [W5_SPEC],
      report: reportOf(leaf, 'isolation', { sealed: false }),
      ledgerRaw: ledgerRawOf('isolation', true),
      roundRunId: LEDGER_RUN,
      roundSummary: ROUND_SUMMARY_OK,
      scan: SCAN_OK,
      expectedLeafAbs: leaf,
      caseAudit: true
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.reasons.some((r) => r.includes('sealed')), JSON.stringify(verdict.reasons)).toBe(true)
  })

  it('真实形状负控：flaky 聚合/多 result 判红（retries=0 下重试属偏离需单独分诊）', () => {
    const leaf = `/repo/test-results/run-${RUN_ID}-w5-isolation`
    const verdict = judgeHistoryCell({
      activeCell: 'w5:isolation',
      specFiles: [W5_SPEC],
      report: flakyReportOf(leaf),
      ledgerRaw: ledgerRawOf('isolation', true),
      roundRunId: LEDGER_RUN,
      roundSummary: ROUND_SUMMARY_OK,
      scan: SCAN_OK,
      expectedLeafAbs: leaf,
      caseAudit: true
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.reasons.some((r) => r.includes('flaky') || r.includes('retry')), JSON.stringify(verdict.reasons)).toBe(true)
  })

  it('外部父轮收口：读输入快照→覆盖父层字段→格目录 round-summary-latest.json 分类正确', async () => {
    const state = freshState()
    const result = await runHistoryE2E({ groupArg: 'w5', repoRoot: '/repo', env: { PATH: '/bin', HOME: '/x' }, platform: 'linux', deps: fakeDeps(state) })
    expect(result.ok, JSON.stringify(result)).toBe(true)
    for (const phase of ['isolation', 'regular'] as const) {
      const path = `/repo/test-results/history-e2e/${RUN_ID}/w5-${phase}/round-summary-latest.json`
      const raw = state.files.get(path)
      expect(raw, `缺格摘要 ${path}`).toBeDefined()
      const summary = JSON.parse(raw ?? '{}') as {
        runId: string | null
        pwRunStamp: string | null
        cliExitCode: number | null
        roundEndExitCodeMatches: boolean | null
      }
      expect(summary.runId).toBe(LEDGER_RUN)
      // 覆盖父层才知字段（快照陈旧值 77/88 → 子码 0 与 round-end exitCode 0）
      expect(summary.cliExitCode).toBe(0)
      expect(summary.roundEndExitCodeMatches).toBe(true)
    }
    const isoRaw = state.files.get(`/repo/test-results/history-e2e/${RUN_ID}/w5-isolation/round-summary-latest.json`) ?? '{}'
    const iso = JSON.parse(isoRaw) as {
      cases: Record<string, number>
      firstFailures: { expected: number; archived: number }
      groups: string[]
      pwRunStamp: string | null
    }
    // stamp 透传（隔离格种子与本格 stamp 一致——真实运行中每格 CLI 覆写快照）
    expect(iso.pwRunStamp).toBe(`${RUN_ID}-w5-isolation`)
    expect(iso.cases.firstPass).toBe(1)
    expect(iso.cases.skipped).toBe(2)
    expect(iso.cases.notRunOrMissingEvidence).toBe(0)
    expect(iso.firstFailures.expected).toBe(1)
    expect(iso.firstFailures.archived).toBe(1)
    expect(iso.groups).toEqual(['history-w5-isolation'])
  })

  it('外部父轮收口负控：输入快照缺失→无格摘要＋reasons 记缺账', async () => {
    const state = freshState()
    const result = await runHistoryE2E({ groupArg: 'w5', repoRoot: '/repo', env: { PATH: '/bin', HOME: '/x' }, platform: 'linux', deps: fakeDeps(state, { snapshotRaw: null }) })
    expect(result.ok).toBe(false)
    expect(result.code).toBe(10)
    expect(JSON.stringify(result.reasons)).toContain('round-summary-input')
    expect(state.files.has(`/repo/test-results/history-e2e/${RUN_ID}/w5-isolation/round-summary-latest.json`)).toBe(false)
    expect(state.files.has(`/repo/test-results/history-e2e/${RUN_ID}/w5-regular/round-summary-latest.json`)).toBe(false)
  })

  it('外部父轮收口负控：快照 runId 与本格轮不符→不采用＋reason', async () => {
    const state = freshState()
    const mismatched = { ...roundSummaryInputFixture('isolation'), runId: 'lr-other-run' }
    const result = await runHistoryE2E({
      groupArg: 'w5',
      repoRoot: '/repo',
      env: { PATH: '/bin', HOME: '/x' },
      platform: 'linux',
      deps: fakeDeps(state, { snapshotRaw: JSON.stringify(mismatched) })
    })
    expect(result.ok).toBe(false)
    expect(JSON.stringify(result.reasons)).toContain('lr-other-run')
    expect(state.files.has(`/repo/test-results/history-e2e/${RUN_ID}/w5-isolation/round-summary-latest.json`)).toBe(false)
  })

  it('外部父轮收口修复回归：子码 23＋有效快照→失败格落父层摘要且入口仍返回 23', async () => {
    const state = freshState()
    state.pwStatusByIndex = [23]
    const result = await runHistoryE2E({ groupArg: 'w5', repoRoot: '/repo', env: { PATH: '/bin', HOME: '/x' }, platform: 'linux', deps: fakeDeps(state) })
    expect(result.ok).toBe(false)
    // 子码透传不变（不盖 0、不被摘要缺证替换）
    expect(result.code).toBe(23)
    expect(JSON.stringify(result.reasons)).toContain('子码 23')
    // 失败格同样收口：父层摘要随格落盘且记录真实子码
    const raw = state.files.get(`/repo/test-results/history-e2e/${RUN_ID}/w5-isolation/round-summary-latest.json`)
    expect(raw, '失败格应有父层摘要').toBeDefined()
    const summary = JSON.parse(raw ?? '{}') as { cliExitCode: number | null; roundEndExitCodeMatches: boolean | null }
    expect(summary.cliExitCode).toBe(23)
    expect(summary.roundEndExitCodeMatches).toBe(true)
  })

  it('judge 结构负控：真实 outputDir 与请求叶不符即红', () => {
    const leaf = `/repo/test-results/run-${RUN_ID}-w5-isolation`
    const result = judgeHistoryCell({
      activeCell: 'w5:isolation',
      specFiles: [W5_SPEC],
      report: reportOf('/other/run-dir', 'isolation'),
      ledgerRaw: ledgerRawOf('isolation', true),
      roundRunId: LEDGER_RUN,
      roundSummary: ROUND_SUMMARY_OK,
      scan: SCAN_OK,
      expectedLeafAbs: leaf,
      caseAudit: true
    })
    expect(result.ok).toBe(false)
    expect(result.reasons.some((r) => r.includes('outputDir'))).toBe(true)
  })

  // [④C §4.1 2026-12-05] Windows 同叶分隔符别例族——③既有修复（a0088956 judge
  // 双侧反斜杠→正斜杠归一）的后补表征测试，非自然「修前红→修后绿」；③红证引
  // PR #6 CI 二跑实测记录（Windows 上 PW 把 config outputDir 报告为正斜杠、
  // 本侧 win32 join 请求为反斜杠——原字符串比较把同叶误判「不符」）。红证另以
  // 文件备份法变异 judge（比较回退为原字符串等值）复取：同叶别例红、负控保持
  // 红，还原后同测全绿（备份即删、diff 确认为空）——留档仓外档案区。
  it('judge Windows 同叶别例：win32 join 请求（反斜杠）↔ PW 报告（正斜杠）应判同', () => {
    // Linux 上构造两形态：请求叶＝path.win32.join（runner-core 原生 join 产物形态），
    // 报告 outputDir＝正斜杠（PW toPosixPath 报告形态）
    const leafAbs = winPath.join('D:', 'repo', 'test-results', `run-${RUN_ID}-w5-isolation`)
    const reportLeaf = `D:/repo/test-results/run-${RUN_ID}-w5-isolation`
    expect(leafAbs.split('\\').length).toBeGreaterThan(1) // 前置：确为反斜杠形态
    const result = judgeHistoryCell({
      activeCell: 'w5:isolation',
      specFiles: [W5_SPEC],
      report: reportOf(reportLeaf, 'isolation'),
      ledgerRaw: ledgerRawOf('isolation', true),
      roundRunId: LEDGER_RUN,
      roundSummary: ROUND_SUMMARY_OK,
      scan: SCAN_OK,
      expectedLeafAbs: leafAbs,
      caseAudit: true
    })
    expect(result.ok, JSON.stringify(result.reasons)).toBe(true)
  })

  it('judge Windows 路径负控：错盘（D: 报告 ↔ E: 请求）仍红', () => {
    const result = judgeHistoryCell({
      activeCell: 'w5:isolation',
      specFiles: [W5_SPEC],
      report: reportOf(`D:/repo/test-results/run-${RUN_ID}-w5-isolation`, 'isolation'),
      ledgerRaw: ledgerRawOf('isolation', true),
      roundRunId: LEDGER_RUN,
      roundSummary: ROUND_SUMMARY_OK,
      scan: SCAN_OK,
      expectedLeafAbs: winPath.join('E:', 'repo', 'test-results', `run-${RUN_ID}-w5-isolation`),
      caseAudit: true
    })
    expect(result.ok).toBe(false)
    expect(result.reasons.some((r) => r.includes('outputDir'))).toBe(true)
  })

  it('judge Windows 路径负控：错叶（同盘不同 UUID）仍红', () => {
    const otherUuid = '0f2504e0-4f89-11d3-9a0c-0305e82c3302'
    const result = judgeHistoryCell({
      activeCell: 'w5:isolation',
      specFiles: [W5_SPEC],
      report: reportOf(`D:/repo/test-results/run-${RUN_ID}-w5-isolation`, 'isolation'),
      ledgerRaw: ledgerRawOf('isolation', true),
      roundRunId: LEDGER_RUN,
      roundSummary: ROUND_SUMMARY_OK,
      scan: SCAN_OK,
      expectedLeafAbs: winPath.join('D:', 'repo', 'test-results', `run-${otherUuid}-w5-isolation`),
      caseAudit: true
    })
    expect(result.ok).toBe(false)
    expect(result.reasons.some((r) => r.includes('outputDir'))).toBe(true)
  })

  it('judge Windows 路径负控：app project 缺 outputDir 仍红', () => {
    const reportMissing = JSON.parse(JSON.stringify(reportOf('/irrelevant', 'isolation'))) as {
      config: { projects: Array<Record<string, unknown>> }
    }
    delete reportMissing.config.projects[0]?.outputDir
    const result = judgeHistoryCell({
      activeCell: 'w5:isolation',
      specFiles: [W5_SPEC],
      report: reportMissing,
      ledgerRaw: ledgerRawOf('isolation', true),
      roundRunId: LEDGER_RUN,
      roundSummary: ROUND_SUMMARY_OK,
      scan: SCAN_OK,
      expectedLeafAbs: winPath.join('D:', 'repo', 'test-results', `run-${RUN_ID}-w5-isolation`),
      caseAudit: true
    })
    expect(result.ok).toBe(false)
    expect(result.reasons.some((r) => r.includes('outputDir'))).toBe(true)
  })

  it('judge Windows 路径负控：`..` 段不消解（词法别名不判同）仍红', () => {
    const dotted = `D:/repo/test-results/run-${RUN_ID}-w5-isolation/../run-${RUN_ID}-w5-isolation`
    const result = judgeHistoryCell({
      activeCell: 'w5:isolation',
      specFiles: [W5_SPEC],
      report: reportOf(dotted, 'isolation'),
      ledgerRaw: ledgerRawOf('isolation', true),
      roundRunId: LEDGER_RUN,
      roundSummary: ROUND_SUMMARY_OK,
      scan: SCAN_OK,
      expectedLeafAbs: winPath.join('D:', 'repo', 'test-results', `run-${RUN_ID}-w5-isolation`),
      caseAudit: true
    })
    expect(result.ok).toBe(false)
    expect(result.reasons.some((r) => r.includes('outputDir'))).toBe(true)
  })

  it('judge 路径形态负控：POSIX 报告 ↔ win 盘符请求（跨形态非同叶）仍红', () => {
    // POSIX 原样对照：归一只统一分隔符形态，不把 /repo/… 判成 D:/repo/…
    const result = judgeHistoryCell({
      activeCell: 'w5:isolation',
      specFiles: [W5_SPEC],
      report: reportOf(`/repo/test-results/run-${RUN_ID}-w5-isolation`, 'isolation'),
      ledgerRaw: ledgerRawOf('isolation', true),
      roundRunId: LEDGER_RUN,
      roundSummary: ROUND_SUMMARY_OK,
      scan: SCAN_OK,
      expectedLeafAbs: winPath.join('D:', 'repo', 'test-results', `run-${RUN_ID}-w5-isolation`),
      caseAudit: true
    })
    expect(result.ok).toBe(false)
    expect(result.reasons.some((r) => r.includes('outputDir'))).toBe(true)
  })
})

/**
 * [F-TESTSYS-01 ④C §4.4] 历史逐格取件回调五例：规划红→绿清单三例（连续两格
 * 更换 latest／失败格仍取档且保留子码／前一格缺摘要不能冒用后一格）＋两条
 * born-green 表征（暂存变量剥离；审查 W-01 未启动格 not_run 记账直测——构建
 * 前红全格记账、中途停止后格记账且当前格真实回执原样保留）。覆盖两面：
 * runner-core 的 onCellEvidence 注入缝（位置=endRound→collectParentRoundSummary
 * 之后、子码早退/judge 与下一次 spawn 之前；异常单列 evidenceErrors 不改子码/
 * 判据）＋scripts/run-history-e2e.mjs 的装配映射（cellEvidenceRequest/
 * makeCellEvidenceCollector——只从格内读父摘要，绝不指向仓根共享 latest）与
 * recordNotRunCells 记账（W-01 最小导出缝）。
 * 取件替身只探「映射到的 summaryPath 是否在档」：collectRoundEvidence 自身的
 * 缺摘要→failed 合约已由 ④B ci-e2e-evidence.test.ts 28 例锁定，此处不重演。
 * 记账表征例用真实临时目录承载回执落盘（用毕即删）。
 */
describe('history-e2e-runner ④C 逐格取件回调', () => {
  function probeCollect(state: FakeState, calls: CellEvidenceRequest[]) {
    return (request: CellEvidenceRequest) => {
      calls.push(request)
      if (state.files.has(normPath(request.summaryPath))) {
        return { status: 'collected', publishable: true, publishedFiles: [`publish/${request.slot}/probe`] }
      }
      return { status: 'failed', publishable: false, publishedFiles: [], reasons: [`round-summary 不可用（探针替身：路径缺失）：${request.summaryPath}`] }
    }
  }

  it('连续两格更换 latest：每格取件只指向本格格内摘要（不冒仓根共享 latest）', async () => {
    const state = freshState()
    // 仓根共享 latest（子 CLI exit 摘要步产物，后格会覆盖前格）预置陈旧内容：
    // 装配若把它当取件源，两格都取到同一份——§4.4「不在 job 末尾追 latest」禁的形态
    state.files.set('/repo/test-results/round-summary-latest.json', '{"schema":"stale-repo-root-latest"}')
    const calls: CellEvidenceRequest[] = []
    const receipts: string[] = []
    const collector = makeCellEvidenceCollector({
      repoRoot: '/repo',
      stagingRoot: '/staging',
      platform: 'linux',
      collect: probeCollect(state, calls),
      writeReceipt: (path) => { receipts.push(normPath(path)) }
    })
    const result = await runHistoryE2E({ groupArg: 'w5', repoRoot: '/repo', env: { PATH: '/bin', HOME: '/x' }, platform: 'linux', deps: { ...fakeDeps(state), onCellEvidence: collector } })
    expect(result.ok, JSON.stringify(result)).toBe(true)
    expect(calls.map((c) => c.slot)).toEqual(['history-w5-isolation', 'history-w5-regular'])
    expect(calls.map((c) => normPath(c.summaryPath))).toEqual([
      `/repo/test-results/history-e2e/${RUN_ID}/w5-isolation/round-summary-latest.json`,
      `/repo/test-results/history-e2e/${RUN_ID}/w5-regular/round-summary-latest.json`
    ])
    for (const call of calls) {
      expect(normPath(call.summaryPath)).not.toBe('/repo/test-results/round-summary-latest.json')
      expect(call.expectedStamp).toBe(`${RUN_ID}-${call.slot.replace('history-', '')}`)
      expect(call.expectedLabel).toBe(call.slot)
      expect(call.expectedPlatform).toBe('linux')
      // 轮号=T2 轮号（每格自己的 lr-… 轮，不是父层 UUID）
      expect(call.roundNo).toBe(LEDGER_RUN)
      expect(normPath(call.roundDir)).toBe(`/repo/test-results/history-e2e/${RUN_ID}/${call.slot.replace('history-', '')}`)
    }
    expect(receipts).toEqual([
      `/staging/results/history-w5-isolation-${LEDGER_RUN}.json`,
      `/staging/results/history-w5-regular-${LEDGER_RUN}.json`
    ])
  })

  it('失败格仍取档且父层保留原子码；取件回调异常单列（不进 reasons、不改 23）', async () => {
    // 第一跑：取件成功——失败格（子码 23）同样执行取件并留回执，退出码仍 23
    const state1 = freshState()
    state1.pwStatusByIndex = [23]
    const calls1: CellEvidenceRequest[] = []
    const ctxChildStatus: Array<number | null> = []
    const collector1 = makeCellEvidenceCollector({
      repoRoot: '/repo',
      stagingRoot: '/staging',
      platform: 'linux',
      collect: probeCollect(state1, calls1),
      writeReceipt: () => {}
    })
    const onCellEvidence = (ctx: HistoryE2ECellEvidenceContext) => { ctxChildStatus.push(ctx.childStatus); collector1(ctx) }
    const result1 = await runHistoryE2E({ groupArg: 'w5', repoRoot: '/repo', env: { PATH: '/bin', HOME: '/x' }, platform: 'linux', deps: { ...fakeDeps(state1), onCellEvidence } })
    expect(result1.ok).toBe(false)
    expect(result1.code).toBe(23)
    expect(result1.childStatus).toBe(23)
    expect(ctxChildStatus).toEqual([23])
    expect(calls1.map((c) => c.slot)).toEqual(['history-w5-isolation'])
    expect(result1.evidenceErrors).toEqual([])
    // 第二跑：取件回调抛异常——异常单列 evidenceErrors，不进 reasons、不改 23、该格无回执
    const state2 = freshState()
    state2.pwStatusByIndex = [23]
    const receipts2: string[] = []
    const collector2 = makeCellEvidenceCollector({
      repoRoot: '/repo',
      stagingRoot: '/staging',
      platform: 'linux',
      collect: () => { throw new Error('取件器暂存根消失') },
      writeReceipt: (path) => { receipts2.push(normPath(path)) }
    })
    const result2 = await runHistoryE2E({ groupArg: 'w5', repoRoot: '/repo', env: { PATH: '/bin', HOME: '/x' }, platform: 'linux', deps: { ...fakeDeps(state2), onCellEvidence: collector2 } })
    expect(result2.ok).toBe(false)
    expect(result2.code).toBe(23)
    expect(result2.childStatus).toBe(23)
    expect((result2.evidenceErrors ?? []).join('\n')).toContain('取件器暂存根消失')
    expect(JSON.stringify(result2.reasons)).not.toContain('取件器暂存根消失')
    expect(receipts2).toEqual([])
  })

  it('负控：前一格格内缺摘要→取件失败零发布，不得冒用仓根共享 latest（即使其中是后格内容）', async () => {
    const state = freshState()
    // 隔离格父层收口被拒（输入快照缺失→collectParentRoundSummary 不落格内摘要；
    // judge 因缺账转红停止——回调先于 judge，judge 红格同样走取件同一路）。
    // 仓根共享 latest 预置后一格（regular）身份的内容：装配若错指向仓根 latest
    // 就会把它冒充隔离格摘要取走——本负控拦截该装配缺陷。
    const staleRegular = { ...roundSummaryInputFixture('regular'), pwRunStamp: `${RUN_ID}-w5-regular` }
    state.files.set('/repo/test-results/round-summary-latest.json', JSON.stringify(staleRegular))
    const calls: CellEvidenceRequest[] = []
    const collector = makeCellEvidenceCollector({
      repoRoot: '/repo',
      stagingRoot: '/staging',
      platform: 'linux',
      collect: probeCollect(state, calls),
      writeReceipt: (path, content) => { state.files.set(normPath(path), content) }
    })
    const result = await runHistoryE2E({ groupArg: 'w5', repoRoot: '/repo', env: { PATH: '/bin', HOME: '/x' }, platform: 'linux', deps: { ...fakeDeps(state, { snapshotRaw: null }), onCellEvidence: collector } })
    expect(result.ok).toBe(false)
    expect(result.code).toBe(10)
    expect(calls.map((c) => c.slot)).toEqual(['history-w5-isolation'])
    const mapped = normPath(calls[0]?.summaryPath ?? '')
    expect(mapped).toBe(`/repo/test-results/history-e2e/${RUN_ID}/w5-isolation/round-summary-latest.json`)
    expect(mapped).not.toBe('/repo/test-results/round-summary-latest.json')
    const receiptRaw = state.files.get(normPath(`/staging/results/history-w5-isolation-${LEDGER_RUN}.json`))
    expect(receiptRaw, '失败取件也应留回执（末尾 CI 完整性检查的判红凭据）').toBeDefined()
    const receipt = JSON.parse(receiptRaw ?? '{}') as { status: string; publishable: boolean; publishedFiles: string[] }
    expect(receipt.status).toBe('failed')
    expect(receipt.publishable).toBe(false)
    expect(receipt.publishedFiles).toEqual([])
  })

  // [④C §4.4] 后补表征例（born green——剥离机制=③既有 cleanEnv 合约，①/①b 已
  // 锁 SYNAPSE_* 前缀模式）：装配开关变量属 SYNAPSE_* 剥离面——暂存根路径不得
  // 泄漏进任何 build/PW 子环境；同时外层协议守卫只拒 CELL/RUN_ID，本变量在即
  // 正常开跑（零 build 拒绝面不得误伤装配开关）。
  it('④C 表征：暂存根环境变量不泄漏进 build/PW 子环境且不触发外层协议守卫', async () => {
    const state = freshState()
    const env = { PATH: '/bin', HOME: '/x', SYNAPSE_CI_E2E_EVIDENCE_STAGING: '/runner/temp/w4c-evidence' }
    const result = await runHistoryE2E({ groupArg: 'w5', repoRoot: '/repo', env, platform: 'linux', deps: fakeDeps(state) })
    expect(result.ok, JSON.stringify(result)).toBe(true)
    expect(state.spawnCalls.length).toBeGreaterThanOrEqual(3)
    for (const sp of state.spawnCalls) {
      expect(sp.env.SYNAPSE_CI_E2E_EVIDENCE_STAGING).toBeUndefined()
    }
    expect(state.spawnCalls.filter((c) => c.args.includes('test'))).toHaveLength(2)
  })

  // [审查 W-01] 未启动格 not_run 记账直测（scripts/run-history-e2e.mjs 主流程
  // recordNotRunCells，经其导出面——W-01 最小测试缝，只加 export 不改行为）。
  // born-green 表征：测的是本批已实现行为，不伪装自然红、不做变异取红。用真实
  // 临时目录承载回执落盘（不触构建/真窗/宿主 PID；用毕即删）。
  it('④C 记账表征（born green）：构建前红——全部计划格逐格记 not_run 回执、不造摘要', () => {
    const staging = mkdtempSync(join(tmpdir(), 'w4c-notrun-build-red-'))
    try {
      const planned = planCells('all')
      expect(planned).toHaveLength(10) // 前置：all=十格（w2–w8 十槽位）
      recordNotRunCells({ stagingRoot: staging, planned, executed: [], reason: '构建前红——not_run 记账，不造摘要' })
      const resultsDir = join(staging, 'results')
      const names = readdirSync(resultsDir).sort()
      // 恰十个槽位回执集合（逐格一档，不合并不遗漏）
      expect(names).toEqual(planned.map((c) => `history-${c.group}-${c.phase}-not-run.json`).sort())
      for (const name of names) {
        const receipt = JSON.parse(readFileSync(join(resultsDir, name), 'utf-8')) as { slot: string; status: string; publishable: boolean; publishedFiles: string[]; reasons: string[] }
        expect(receipt.status).toBe('not_run')
        expect(receipt.publishable).toBe(false)
        expect(receipt.publishedFiles).toEqual([])
        expect(receipt.reasons[0] ?? '').toContain('not_run')
      }
      // 不造摘要：零发布（publish/ 不存在）、无任何摘要形文件
      expect(existsSync(join(staging, 'publish'))).toBe(false)
      expect(names.some((n) => n.includes('round-summary'))).toBe(false)
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  })

  it('④C 记账表征（born green）：中途停止——当前格保留真实回执、后续格记 not_run、不冒用不造摘要', () => {
    const staging = mkdtempSync(join(tmpdir(), 'w4c-notrun-stop-'))
    try {
      const planned = planCells('w5')
      // 预写隔离格「真实回执」（形态=取件回调在格运行时已写的 EvidenceResult）
      const resultsDir = join(staging, 'results')
      mkdirSync(resultsDir, { recursive: true })
      const realReceipt = { slot: 'history-w5-isolation', status: 'collected', publishable: true, publishedFiles: ['publish/history-w5-isolation/lr-x/test-results/round-summary-latest.json'] }
      const isoReceiptPath = join(resultsDir, 'history-w5-isolation-lr-fakerun.json')
      writeFileSync(isoReceiptPath, JSON.stringify(realReceipt))
      // 隔离格失败停止：executed 只含隔离格（常规格未启动）
      recordNotRunCells({ stagingRoot: staging, planned, executed: [{ cell: 'w5:isolation' }], reason: '本格未启动（前一格失败停止）——not_run 记账，不造摘要' })
      const names = readdirSync(resultsDir).sort()
      // 恰两份：隔离格真实回执原样在档＋常规格 not_run 记账
      expect(names).toEqual(['history-w5-isolation-lr-fakerun.json', 'history-w5-regular-not-run.json'])
      // 真实回执字节原样——不被 not_run 覆盖、不冒用为后格凭据
      expect(readFileSync(isoReceiptPath, 'utf-8')).toBe(JSON.stringify(realReceipt))
      const regReceipt = JSON.parse(readFileSync(join(resultsDir, 'history-w5-regular-not-run.json'), 'utf-8')) as { slot: string; status: string; publishedFiles: string[] }
      expect(regReceipt.slot).toBe('history-w5-regular')
      expect(regReceipt.status).toBe('not_run')
      expect(regReceipt.publishedFiles).toEqual([])
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  })
})
