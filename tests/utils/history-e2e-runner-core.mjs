/**
 * 历史 e2e 串行 runner 核心（t4a-replan §B / ③-B；公开入口=
 * scripts/run-history-e2e.mjs，本件不直接面向用户）。
 *
 * 职责四条：
 * 1. 计划（planCells）：组档格单一来源=tests/utils/history-e2e-manifest.ts；
 *    `--group wN` 取该组全部非空格（w5 两格）、`--group all` 按 w2→w8 展开全部
 *    10 格；单选非法组=用法失败。
 * 2. 排他建包与构建：工作树根非递归 mkdir('.e2e-history-builds')——已存在
 *    （即使为空）第一次 build 前即停（code 3），不复用不清空、runner 对建包根
 *    无递归删除权；每档以 process.execPath 调本地 electron-vite CLI
 *    `build --outDir <根>/<runId>/<档>`，成功且 main/preload/renderer 入口存在
 *    后才写 `private:true, main:'main/index.js'` 私有包。只给隔离 build 注入
 *    SYNAPSE_BUILD_HISTORY_ISOLATION=1。
 * 3. 逐格串行执行：每格显式 `--output <仓根>/test-results/run-<runId>-<组档>`
 *    （只接受尚不存在的固定叶目录）；PW/构建子环境按黑名单剥离外层试验面
 *    （SYNAPSE_*、CI、PW_*、T4_LEGACY_EVIDENCE 四类模式，实现见 cleanEnv），
 *    桌面/显示/locale 等宿主变量全量保留；CELL＋RUN_ID＋T2 父层轮 env 显式
 *    下发。Linux
 *    每个 PW 调用套
 *    scripts/run-e2e-1024.sh 显示包装（内外退出码契约）；Windows 直接执行本地
 *    Node CLI。子码非零保留原值返回，外层失败不盖 0。
 * 4. 判结果（judgeHistoryCell，不写第二本账）：每格 pw.json、子码、T2 执行轮落
 *    test-results/history-e2e/<runId>/<组档>/（不在 PW 会预清目录内）；判据
 *    红即本格失败（code 10），首败保留组/档/标题/子码/证据路径。
 *
 * 注入缝（fs/spawnSync/roundFactory/makeRunId/summarizeRound/scanLedger/
 * onCellEvidence——④C 逐格取件，仅显式 CI 暂存上下文由生产入口装配）仅供
 * tests/unit/tools/history-e2e-runner.test.ts 与 scripts/run-history-e2e.mjs；
 * 正常本地运行不传 deps。类型垫片=同名 .d.mts。
 */
import { spawnSync as realSpawnSync } from 'node:child_process'
import * as realFs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beginLaunchRound, LAUNCH_LOG_DIR_ENV, LAUNCH_RUN_ID_ENV, scanLedgerLaunches, summarizeRound } from './e2e-launch-log.mjs'
import { buildRoundSummary, writeRoundSummaryFileSync } from './e2e-round-summary.ts'
import { decodeFromSnapshot } from './e2e-first-failure.ts'
import { judgeHistoryCell } from './history-e2e-judge.mjs'
import { SYNAPSE_HISTORY_E2E_CELL, SYNAPSE_HISTORY_E2E_RUN_ID } from './history-e2e-case.ts'
import { HISTORY_E2E_SPECS } from './history-e2e-manifest.ts'

const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT_FROM_MODULE = join(MODULE_DIR, '..', '..')
const ELECTRON_VITE_CLI = join(REPO_ROOT_FROM_MODULE, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')
const PW_CLI = join(REPO_ROOT_FROM_MODULE, 'node_modules', 'playwright', 'cli.js')
const DISPLAY_WRAPPER = join(REPO_ROOT_FROM_MODULE, 'scripts', 'run-e2e-1024.sh')
const FIRST_FAILURE_REPORTER = './tests/e2e/first-failure-reporter.ts'
// 构建产物入口（相对档目录；齐备后才写私有包——缺一即停，不启动）。
// preload 条目＝index.cjs：electron.vite.config.ts preload 段 entryFileNames
// 固定 '[name].cjs'（沙箱渲染器不支持 ESM preload）；③真窗验收 B 首跑以真实
// 构建抓到本常量误写 index.js（证据=仓外 20261205-w3-accept-b/01-group-all.log
// 退出码 5 入口缺失），单测 mock 同一事实同步修正（理由随批申报）。
const BUILD_ENTRIES = ['main/index.js', 'preload/index.cjs', 'renderer/index.html']

/** 组档格计划（清单单一来源；清单为空格的组天然不出现）。 */
export function planCells(groupArg, specs = HISTORY_E2E_SPECS) {
  const groups = [...new Set(specs.map((e) => e.group))]
  if (typeof groupArg !== 'string' || (groupArg !== 'all' && !groups.includes(groupArg))) {
    throw new Error(`--group 非法：${String(groupArg)}（合法=w2|w3|w4|w5|w6|w7|w8|all）`)
  }
  const selectedGroups = groupArg === 'all' ? groups : [groupArg]
  const cells = []
  for (const group of selectedGroups) {
    for (const entry of specs) {
      if (entry.group !== group) continue
      const id = `${entry.group}:${entry.phase}`
      let cell = cells.find((c) => c.cell === id)
      if (cell === undefined) {
        cell = { cell: id, group: entry.group, phase: entry.phase, specFiles: [] }
        cells.push(cell)
      }
      if (!cell.specFiles.includes(entry.spec)) cell.specFiles.push(entry.spec)
    }
  }
  return cells
}

/** PW/构建子环境黑名单剥离（t4a-replan §B.2）：剥外层波次/rollout/开发服务/
 * 禁账开关（SYNAPSE_* 试验面、CI 与验收期注入的 PW_/T4_* 工具变量）；wrapper
 * 会话的通用桌面/显示/locale 变量全量保留。③真窗验收 B 首跑实证：白名单式
 * 削减（仅 PATH/HOME）使 Electron 在 PW 子环境零输出秒退（exitCode=1≈50ms、
 * 无 stderr——证据=仓外 20261205-w3-accept-b/01-group-all.log 与 ddmin/probe
 * 探针族：完整继承活、白名单面稳定死）；修复按规划原文意图只挡试验开关，
 * 不挡 LANG/XDG/GTK 等宿主桌面变量。CELL/RUN_ID/LAUNCH/G0 等协议变量同属
 * SYNAPSE_ 前缀被剥，由调用点 extra 显式注入本入口自组的值。 */
const ENV_STRIP_PATTERN = /^(?:SYNAPSE_[A-Z0-9_]+|CI|PW_[A-Z0-9_]+|T4_LEGACY_EVIDENCE)$/

function cleanEnv(env, platform, extra = {}) {
  const out = {}
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== 'string') continue
    if (ENV_STRIP_PATTERN.test(key)) continue
    out[key] = value
  }
  return { ...out, ...extra }
}

function readTextSafe(fs, path) {
  try {
    return fs.readFileSync(path, 'utf-8')
  } catch {
    return null
  }
}

/** round-end.json 的 exitCode（父层在 endRound extra 里写入；缺/非法=null 缺证） */
function readRoundEndExitCode(fs, roundDir) {
  const raw = readTextSafe(fs, join(roundDir, 'round-end.json'))
  if (raw === null) return null
  try {
    const end = JSON.parse(raw)
    return typeof end?.exitCode === 'number' ? end.exitCode : null
  } catch {
    return null
  }
}

/**
 * 外部父轮完整摘要收口（②工单点名交③的收口面）：reporter exit 摘要步已把该次
 * RoundSummaryInput 原样落 `test-results/round-summary-input-latest.json`（活
 * 观测，不经 pw.json 有损重建）；但该步在子 CLI 进程退出时执行——彼时父层尚未
 * 写 round-end.json，子侧摘要的 T2 数恒为 null。本函数在每格 endRound＋账本
 * 扫描之后、子码早退与 judge 之前运行（成功/失败格都收口——总规「成功和失败
 * 各留一份小摘要」）：读快照→核 runId（不一致不采用、记 reason 不猜）→
 * 覆盖父层才知字段（cliExitCode=子码、roundEndExitCode=round-end.json 的
 * exitCode、launchDir=本格执行轮目录）→复用同一 buildRoundSummary 把完整摘要
 * 经 writeRoundSummaryFileSync 写进该格证据目录。快照缺失/形状非法/轮号不符→
 * 无摘要＋reason（缺账如实，不造假摘要；不改变 passed/skipped 等既有判据）。
 */
function collectParentRoundSummary({ fs, writeSummary, repoRoot, evidenceDir, round, childStatus, notes }) {
  const snapshotPath = join(repoRoot, 'test-results', 'round-summary-input-latest.json')
  const raw = readTextSafe(fs, snapshotPath)
  if (raw === null) {
    notes.push(`round-summary-input 快照缺失（reporter exit 摘要步未落盘——缺账如实）：${snapshotPath}`)
    return
  }
  let snapshot
  try {
    // 快照解码读回点（与 reporter 落盘点 encodeForSnapshot 成对）：标记形态恢复
    // Buffer——recordDigest 对其判读与子层直构同判（相同 body 幂等/不同 body 冲突）
    snapshot = decodeFromSnapshot(JSON.parse(raw))
  } catch {
    snapshot = null
  }
  const shapeOk =
    snapshot !== null && typeof snapshot === 'object' &&
    typeof snapshot.sawTestEnd === 'boolean' &&
    Array.isArray(snapshot.records) &&
    Array.isArray(snapshot.collectedCaseKeys)
  if (!shapeOk) {
    notes.push(`round-summary-input 快照形状非法（不采用、不猜）：${snapshotPath}`)
    return
  }
  if (snapshot.runId !== round.runId()) {
    notes.push(`round-summary-input 快照 runId 与本格轮不符（不采用、不猜）：${String(snapshot.runId)} ≠ ${round.runId()}`)
    return
  }
  snapshot.cliExitCode = childStatus
  snapshot.roundEndExitCode = readRoundEndExitCode(fs, round.dir)
  snapshot.launchDir = round.dir
  try {
    const summary = buildRoundSummary(snapshot)
    if (summary === null) {
      notes.push('buildRoundSummary 返回 null（sawTestEnd=false——快照与门不符，不造假摘要）')
      return
    }
    writeSummary(join(evidenceDir, 'round-summary-latest.json'), summary)
  } catch (err) {
    notes.push(`round-summary 构建/落盘失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

/** 逐格执行＋判读（子码非零保留原值；判据红 code=10）。 */
async function runCell(ctx) {
  const { cell, runId, repoRoot, env, platform, fs, spawn, roundFactory, summarize, scanLedger, writeSummary, onCellEvidence, specFiles } = ctx
  const [group, phase] = cell.split(':')
  const evidenceDir = join(repoRoot, 'test-results', 'history-e2e', runId, `${group}-${phase}`)
  const leafAbs = join(repoRoot, 'test-results', `run-${runId}-${group}-${phase}`)
  const pwJsonPath = join(evidenceDir, 'pw.json')
  const failBase = { cell, group, phase, evidenceDir, pwJsonPath, buildRoot: ctx.buildRoot, runId }
  try {
    fs.mkdirSync(evidenceDir, { recursive: true })
  } catch (err) {
    return { ok: false, code: 1, reasons: [`证据目录创建失败：${err instanceof Error ? err.message : String(err)}`], ...failBase }
  }
  if (fs.existsSync(leafAbs)) {
    return { ok: false, code: 4, reasons: [`本格 PW 输出叶目录已存在（只接受真实 test-results/ 下尚不存在的固定叶目录）：${leafAbs}`], ...failBase }
  }
  const round = roundFactory({ label: `history-${group}-${phase}`, rootDir: evidenceDir })
  const childEnv = cleanEnv(env, platform, {
    [SYNAPSE_HISTORY_E2E_CELL]: cell,
    [SYNAPSE_HISTORY_E2E_RUN_ID]: runId,
    [LAUNCH_LOG_DIR_ENV]: round.dir,
    [LAUNCH_RUN_ID_ENV]: round.runId(),
    // PW_RUN_STAMP 逃生门（playwright.config.ts:50 每进程求值点）预置父层已知
    // 值——reporter 的 pwRunStamp 可与父层对账（--output 叶目录仍由 CLI 覆盖）
    PW_RUN_STAMP: `${runId}-${group}-${phase}`,
    PLAYWRIGHT_JSON_OUTPUT_FILE: pwJsonPath
  })
  const pwArgs = ['test', ...specFiles, '--project=app', '--output', leafAbs, '--reporter', `list,${FIRST_FAILURE_REPORTER},json`]
  const command = platform === 'win32'
    ? { cmd: process.execPath, args: [PW_CLI, ...pwArgs] }
    : { cmd: 'bash', args: [DISPLAY_WRAPPER, process.execPath, PW_CLI, ...pwArgs] }
  console.log(`[history-e2e] ${cell} 开始（串行单 worker；证据=${evidenceDir}）`)
  const r = spawn(command.cmd, command.args, { cwd: repoRoot, env: childEnv, stdio: 'inherit' })
  const childStatus = typeof r.status === 'number' ? r.status : null
  try {
    round.endRound(childStatus === 0 ? 'ok' : `exit-${childStatus ?? `signal-${String(r.signal)}`}`, {
      // exitCode 供父层收口读 roundEndExitCode（与子码核对 roundEndExitCodeMatches）
      exitCode: childStatus,
      launchEvidence: scanLedger(round.attemptsPath, round.runId())
    })
  } catch {
    // end 写失败不改测试结论（end 缺席=记录不完整，由 summarize 如实呈现）
  }
  try {
    console.log(`[history-e2e 轮对账 ${cell}] ${JSON.stringify(summarize(round.dir, round.runId()))}`)
  } catch {
    // 对账摘要输出失败不影响测试结论
  }
  try {
    fs.writeFileSync(join(evidenceDir, 'exit-code.json'), `${JSON.stringify({ cell, childStatus, signal: r.signal ?? null })}\n`)
  } catch {
    // 子码落盘失败不阻塞判读（pw.json 与轮记录仍是判据主面）
  }
  // 外部父轮完整摘要收口（judge 与子码早退之前——成功/失败格都要随格留摘要；
  // 总规「成功和失败各留一份小摘要」）：缺账 reason 在失败路径追加进诊断、在
  // 成功路径进 judge reasons——只追加自己的缺证面，不改子码透传与既有判据
  const summaryNotes = []
  collectParentRoundSummary({ fs, writeSummary, repoRoot, evidenceDir, round, childStatus, notes: summaryNotes })
  // [F-TESTSYS-01 ④C §4.4] 逐格取件回调（可选父层同步缝；正常本地不装配，生产
  // 入口仅显式 CI 暂存上下文传）：位置=collectParentRoundSummary 之后、子码早退
  // /judge 与下一次 spawn 之前——成功格、失败格、judge 红而子码 0 的格走同一
  // 路（回调先于 judge，judge 红时取件已完成）。回调只收父层已知身份（UUID/
  // 组/档/T2 runId/round.dir/格目录/输出叶/子码），不含判读结果；格判读行归
  // judge 路径，不在回调里产生。装配侧只从格内读父摘要
  // （run-history-e2e.mjs cellEvidenceRequest）。异常单列 evidenceErrors：不进
  // reasons、不改子码/判据（父层留原子码），由末尾 CI 完整性检查按回执缺失
  // 独立判红。
  const evidenceErrors = []
  if (typeof onCellEvidence === 'function') {
    try {
      onCellEvidence({
        cell, runId, group, phase,
        t2RunId: round.runId(),
        roundDir: round.dir,
        evidenceDir,
        leafAbs,
        childStatus
      })
    } catch (err) {
      const message = `逐格取件回调异常（${cell}）：${err instanceof Error ? err.message : String(err)}`
      evidenceErrors.push(message)
      console.log(`[history-e2e 取件异常 ${cell}] ${message}——单列不判格，回执缺失由末尾 CI 完整性检查独立判红`)
    }
  }
  if (childStatus !== 0) {
    // [④C §4.4] 子码非零格的判读行：记子码本身、judge 标 not_run（不调 judge）
    console.log(`[history-e2e 格判读 ${cell}] ${JSON.stringify({ judge: 'not_run', childStatus })}`)
    return {
      ok: false,
      code: childStatus ?? 1,
      childStatus,
      reasons: [
        `playwright test（${cell}）子码 ${childStatus ?? `signal-${String(r.signal)}`}——子码保留原值，不盖 0`,
        ...summaryNotes
      ],
      evidenceErrors,
      attemptsPath: round.attemptsPath,
      ...failBase
    }
  }
  let report = null
  const reportRaw = readTextSafe(fs, pwJsonPath)
  if (reportRaw !== null) {
    try {
      report = JSON.parse(reportRaw)
    } catch {
      report = null
    }
  }
  const roundSummary = (() => {
    try {
      return summarize(round.dir, round.runId())
    } catch {
      return null
    }
  })()
  const scan = (() => {
    try {
      return scanLedger(round.attemptsPath, round.runId())
    } catch {
      return null
    }
  })()
  const ledgerRaw = readTextSafe(fs, round.attemptsPath)
  const verdict = judgeHistoryCell({
    activeCell: cell,
    specFiles,
    report,
    ledgerRaw,
    roundRunId: round.runId(),
    roundSummary,
    scan,
    expectedLeafAbs: leafAbs,
    caseAudit: platform === 'linux',
    extraReasons: summaryNotes
  })
  // [④C §4.4/§4.6] 子码 0 路径只调唯一一次原 judge（上方，未变）；判读结果在
  // 下一次 spawn 前写入作业日志（本函数返回后才轮到下一格）：组档、project、
  // 仓内相对 spec、原标题路径与真实状态（run/skip）＋格判读一行可核。
  console.log(`[history-e2e 格判读 ${cell}] ${JSON.stringify({
    judge: verdict.ok ? 'pass' : 'red',
    project: 'app',
    spec: specFiles,
    run: verdict.titles.run,
    skip: verdict.titles.skip,
    ...(verdict.ok ? {} : { failingTitles: verdict.failingTitles })
  })}`)
  if (!verdict.ok) {
    return {
      ok: false,
      code: 10,
      childStatus: 0,
      reasons: verdict.reasons,
      failingTitles: verdict.failingTitles,
      titles: verdict.titles,
      evidenceErrors,
      attemptsPath: round.attemptsPath,
      ...failBase
    }
  }
  return { ok: true, cell, evidenceDir, titles: verdict.titles, ledgerOkCount: verdict.ledgerOkCount, ledgerAttemptCount: verdict.ledgerAttemptCount, evidenceErrors }
}

/**
 * 主流程：--group 单选或 all → 排他建包 → 按档构建 → 逐格串行 → 全绿 0 /
 * 首败非零（子码或判据码）。任何失败路径都保留建包根与证据（runner 无删除权）。
 */
export async function runHistoryE2E({
  groupArg,
  repoRoot,
  env = process.env,
  platform = process.platform,
  deps = {}
}) {
  const fs = deps.fs ?? realFs
  const spawn = deps.spawnSync ?? realSpawnSync
  const roundFactory = deps.roundFactory ?? ((opts) => beginLaunchRound(opts))
  const makeRunId = deps.makeRunId ?? (() => randomUUID())
  const summarize = deps.summarizeRound ?? summarizeRound
  const scanLedger = deps.scanLedger ?? scanLedgerLaunches
  const writeSummary = deps.writeRoundSummaryFileSync ?? writeRoundSummaryFileSync
  const buildRoot = join(repoRoot, '.e2e-history-builds')
  let cells
  try {
    cells = planCells(groupArg)
  } catch (err) {
    return { ok: false, code: 2, reasons: [err instanceof Error ? err.message : String(err)], buildRoot }
  }
  // 外层协议变量检查：选择协议 CELL/RUN_ID 由本入口自行生成并干净下发；外层
  // 已带其一（半套）或全套同置都无法被 honoring——零 build 拒绝（不占建包根、
  // 不起窗），让调用方先 unset。旧波次开关属可剥离污染（①负控：只进不了子环境）。
  const outerCell = env[SYNAPSE_HISTORY_E2E_CELL]
  const outerRunId = env[SYNAPSE_HISTORY_E2E_RUN_ID]
  const outerCellSet = typeof outerCell === 'string' && outerCell !== ''
  const outerRunIdSet = typeof outerRunId === 'string' && outerRunId !== ''
  if (outerCellSet || outerRunIdSet) {
    return {
      ok: false,
      code: 2,
      reasons: [
        `外层环境已带历史选择协议变量（${SYNAPSE_HISTORY_E2E_CELL}=${outerCellSet ? '在' : '缺'}、${SYNAPSE_HISTORY_E2E_RUN_ID}=${outerRunIdSet ? '在' : '缺'}——半套/全套均拒绝）：本入口自行生成 CELL/RUN_ID 并以干净子环境下发，请先 unset 再跑`
      ],
      buildRoot
    }
  }
  try {
    fs.mkdirSync(buildRoot, { recursive: false })
  } catch (err) {
    if (err !== null && typeof err === 'object' && err.code === 'EEXIST') {
      return {
        ok: false,
        code: 3,
        reasons: [`排他建包根已存在（即使为空也不复用不清空，首次 build 前即停）——按名核对后人工处置：${buildRoot}`],
        buildRoot
      }
    }
    return { ok: false, code: 1, reasons: [`建包根创建失败：${err instanceof Error ? err.message : String(err)}`], buildRoot }
  }
  const runId = makeRunId()
  const phases = [...new Set(cells.map((c) => c.phase))]
  const buildDirs = {}
  for (const phase of phases) {
    const dir = join(buildRoot, runId, phase)
    const extra = phase === 'isolation' ? { SYNAPSE_BUILD_HISTORY_ISOLATION: '1' } : {}
    const r = spawn(process.execPath, [ELECTRON_VITE_CLI, 'build', '--outDir', dir], {
      cwd: repoRoot,
      env: cleanEnv(env, platform, extra),
      stdio: 'inherit'
    })
    if (r.status !== 0) {
      return {
        ok: false,
        code: typeof r.status === 'number' ? r.status : 1,
        childStatus: r.status,
        phase,
        reasons: [`electron-vite build（${phase} 档）退出码 ${r.status ?? `signal-${String(r.signal)}`}——子码保留原值`],
        buildRoot,
        runId
      }
    }
    for (const entry of BUILD_ENTRIES) {
      if (!fs.existsSync(join(dir, entry))) {
        return {
          ok: false,
          code: 5,
          phase,
          reasons: [`构建产物入口缺失：${join(dir, entry)}（不写私有包、不启动）`],
          buildRoot,
          runId
        }
      }
    }
    fs.writeFileSync(
      join(dir, 'package.json'),
      `${JSON.stringify({ name: `synapse-history-${phase}-${runId.slice(0, 8)}`, private: true, main: 'main/index.js' }, null, 2)}\n`
    )
    buildDirs[phase] = dir
  }
  const evidenceBase = join(repoRoot, 'test-results', 'history-e2e', runId)
  const results = []
  // ④C 逐格取件异常单列聚合（不参与退出码——末尾 CI 完整性检查独立判红）
  const evidenceErrors = []
  for (const cell of cells) {
    const outcome = await runCell({
      cell: cell.cell,
      specFiles: cell.specFiles,
      runId,
      repoRoot,
      env,
      platform,
      fs,
      spawn,
      roundFactory,
      summarize,
      scanLedger,
      writeSummary,
      onCellEvidence: deps.onCellEvidence,
      buildRoot
    })
    results.push({ cell: outcome.cell, ok: outcome.ok, titles: outcome.titles ?? null, evidenceDir: outcome.evidenceDir ?? null })
    evidenceErrors.push(...(outcome.evidenceErrors ?? []))
    if (!outcome.ok) {
      return { ...outcome, buildRoot, runId, results, evidenceBase, buildDirs, evidenceErrors }
    }
  }
  return { ok: true, code: 0, runId, buildRoot, buildDirs, evidenceBase, results, evidenceErrors }
}
