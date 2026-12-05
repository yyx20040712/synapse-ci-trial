#!/usr/bin/env node
/**
 * 历史 e2e（W2–W8）单一串行入口（t4a-replan §B / ③-B；同批撤七个旧
 * run-wN-isolation-e2e.mjs，不留兼容壳；常规 npm run test:e2e 不变）。
 *
 * 用法：node scripts/run-history-e2e.mjs --group w2|w3|w4|w5|w6|w7|w8|all
 * （公开用法直接调本入口，不再外包一层；Linux 内部每个 PW 调用经
 * scripts/run-e2e-1024.sh 显示包装，Windows 直接本地 CLI。）
 *
 * 行为要点（replan §B 全文为准）：
 * - 排他建包根 `<仓根>/.e2e-history-builds/`：非递归 mkdir，已存在（即使为
 *   空）第一次 build 前即停（退出码 3）；成功只写 `<根>/<runId>/{isolation,
 *   regular}`。runner 对建包根无递归删除权、不认领上轮；失败/中断保留目录并
 *   报非零。下一次显式运行前，由创建者核对本轮已结束、证据已留后按名释放。
 * - 每格证据（pw.json/子码/T2 执行轮）在 `test-results/history-e2e/<runId>/
 *   <组档>/`；PW 输出叶目录=`test-results/run-<runId>-<组档>`。
 * - 判结果不写第二本账：本档按原业务断言 passed、反档守卫 skipped、T2 账本有
 *   真实 ok 行、Linux 逐题 t3-case-audit 有自有 ok 行且尝试键双向一致；缺
 *   报告/启用题全跳/缺证→非零。首败保留组/档/标题/子码/证据路径。
 * - 子进程环境按③黑名单剥离（只剥 SYNAPSE_*、CI、PW_*、T4_LEGACY_EVIDENCE
 *   四类模式；wrapper 会话桌面/显示/locale 变量全量保留——旧头注的「白名单
 *   重组 PATH/HOME」与实现不符且③真窗验收 B 实证白名单削减使 Electron 零输
 *   出秒退，随④C 更正为黑名单口径）；只给隔离 build 加
 *   SYNAPSE_BUILD_HISTORY_ISOLATION=1。
 * - [④C §4.4] 仅当 SYNAPSE_CI_E2E_EVIDENCE_STAGING 指向已预建暂存根（显式 CI
 *   暂存上下文）时装配逐格取件（scripts/ci-e2e-evidence.mjs
 *   collectRoundEvidence）：每格 endRound→格内摘要收口后、judge 前同步取件，
 *   回执写 `<暂存根>/results/<格槽>-<T2 轮号>.json`；未启动格只记 not_run
 *   （`<格槽>-not-run.json`），不为它们造摘要。取件异常单列不改子码——由末尾
 *   CI 完整性检查独立判红。该变量属 SYNAPSE_* 剥离面，暂存路径不进历史
 *   build/PW 子环境；正常本地不带此变量，行为与③完全一致。
 * 退出码：0=全格判绿；2=用法（--group 非法/缺失、暂存根指向非目录）；3=建包
 * 根被占用；4=输出叶目录已存在；5=构建产物入口缺失；10=判据红；其余=构建/PW
 * 子码原值透传。
 */
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beginLaunchRound, scanLedgerLaunches, summarizeRound } from '../tests/utils/e2e-launch-log.mjs'
import { planCells, runHistoryE2E } from '../tests/utils/history-e2e-runner-core.mjs'
import { collectRoundEvidence, notRunEvidenceResult } from './ci-e2e-evidence.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// ── [④C §4.4] CI 逐格取件装配（仅显式暂存上下文启用；导出面供单测直测映射） ──

/** 显式 CI 暂存上下文开关：指向调用方按作业排他预建的暂存根即装配逐格取件 */
export const EVIDENCE_STAGING_ENV = 'SYNAPSE_CI_E2E_EVIDENCE_STAGING'
/** 取件回执目录（暂存根内、publish/ 外——作业控制信息不进 publish/，§3.2.2） */
const RECEIPTS_DIR = 'results'

/**
 * 格→取件参数映射（装配映射唯一真源；单测负控「前一格缺摘要不能冒用后一格」
 * 锚点）：stamp=父层预置的 `<UUID>-<组>-<档>`（runner-core PW_RUN_STAMP 同
 * 源）；label=T2 round-start 的 `history-<组>-<档>`；摘要只从格内读
 * （collectParentRoundSummary 的格内落盘）——绝不指向仓根共享的
 * test-results/round-summary-latest.json（那是子 CLI exit 摘要步的产物，后格
 * 会覆盖前格，指向它即 §4.4 明令禁止的「job 末尾追 latest」冒用形态）。首败
 * 指针仍相对仓根（collectRoundEvidence 按其 repoRoot 解析数据指针）。
 */
export function cellEvidenceRequest({ repoRoot: root, stagingRoot: staging, platform, runId, group, phase, t2RunId, roundDir, evidenceDir }) {
  return {
    repoRoot: root,
    stagingRoot: staging,
    slot: `history-${group}-${phase}`,
    expectedStamp: `${runId}-${group}-${phase}`,
    expectedPlatform: platform,
    expectedLabel: `history-${group}-${phase}`,
    summaryPath: join(evidenceDir, 'round-summary-latest.json'),
    roundDir,
    roundNo: t2RunId
  }
}

function writeReceiptFile(path, content) {
  fs.mkdirSync(dirname(path), { recursive: true })
  fs.writeFileSync(path, content)
}

/**
 * 逐格取件回调工厂（父层同步缝；collect/writeReceipt 可注入=单测替身，生产
 * 默认=ci-e2e-evidence.mjs collectRoundEvidence＋node fs 直写回执）。回执=
 * EvidenceResult JSON，落 `<暂存根>/results/<格槽>-<T2 轮号>.json`——每格目的
 * 叶排他、不覆盖；异常原样上抛（runner-core 捕获后单列 evidenceErrors）。
 */
export function makeCellEvidenceCollector({ repoRoot: root, stagingRoot: staging, platform, collect = collectRoundEvidence, writeReceipt = writeReceiptFile }) {
  const resultsDir = join(staging, RECEIPTS_DIR)
  return function onCellEvidence(ctx) {
    const request = cellEvidenceRequest({ repoRoot: root, stagingRoot: staging, platform, ...ctx })
    const result = collect(request)
    const receiptPath = join(resultsDir, `${request.slot}-${request.roundNo}.json`)
    writeReceipt(receiptPath, `${JSON.stringify(result, null, 2)}\n`)
    const files = Array.isArray(result?.publishedFiles) ? result.publishedFiles.length : 0
    console.log(`[history-e2e 取件 ${ctx.cell}] status=${String(result?.status ?? 'unknown')} publishable=${result?.publishable === true} files=${files} 回执=${receiptPath}`)
    return result
  }
}

/**
 * 未启动格记账（§4.4：构建前红或中途停止的后续格标 not_run，不为它们造摘要；
 * §3.2.5：未启动不造空摘要、零发布）。executed=本轮实际执行过的格
 * （result.results），其余计划格各写一条 not_run 回执。导出面仅供
 * tests/unit/tools/history-e2e-runner.test.ts 直测记账（审查 W-01 最小测试缝；
 * 只加 export，不改行为）。
 */
export function recordNotRunCells({ stagingRoot, planned, executed, reason }) {
  const resultsDir = join(stagingRoot, RECEIPTS_DIR)
  const executedCells = new Set((Array.isArray(executed) ? executed : []).map((entry) => entry.cell))
  for (const plannedCell of planned) {
    if (executedCells.has(plannedCell.cell)) continue
    const [group, phase] = plannedCell.cell.split(':')
    const slot = `history-${group}-${phase}`
    const result = notRunEvidenceResult({ slot, reason })
    const receiptPath = join(resultsDir, `${slot}-not-run.json`)
    writeReceiptFile(receiptPath, `${JSON.stringify(result, null, 2)}\n`)
    console.log(`[history-e2e 取件记账 ${plannedCell.cell}] not_run 回执=${receiptPath}`)
  }
}

function usageError() {
  return new Error('用法: node scripts/run-history-e2e.mjs --group w2|w3|w4|w5|w6|w7|w8|all（恰一 --group）')
}

function parseGroupArg(argv) {
  const values = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--group') {
      const value = argv[i + 1]
      if (value === undefined) throw usageError()
      values.push(value)
      i += 1
    } else if (arg.startsWith('--group=')) {
      values.push(arg.slice('--group='.length))
    } else {
      throw usageError()
    }
  }
  if (values.length !== 1) throw usageError()
  return values[0]
}

async function main() {
  let groupArg
  let usageFailed = false
  try {
    groupArg = parseGroupArg(process.argv.slice(2))
  } catch (err) {
    usageFailed = true
    console.error(`[history-e2e] ${err instanceof Error ? err.message : String(err)}`)
    process.exitCode = 2
  }
  if (usageFailed) return
  // 显式 CI 暂存上下文：环境变量在即装配（缺目录即早退，先于任何 build 浪费
  // 两档构建）；不设则与③完全一致（正常本地无回调、不新写长期文件）。
  const stagingRoot = process.env[EVIDENCE_STAGING_ENV]
  let onCellEvidence
  if (typeof stagingRoot === 'string' && stagingRoot !== '') {
    let stagingOk = false
    try {
      stagingOk = fs.statSync(stagingRoot).isDirectory()
    } catch {
      stagingOk = false
    }
    if (!stagingOk) {
      console.error(`[history-e2e] ${EVIDENCE_STAGING_ENV} 指向非目录（暂存根须由调用方按作业排他预建——④B w4b 首轮实证：缺建即取件 exit 2）：${stagingRoot}`)
      process.exitCode = 2
      return
    }
    onCellEvidence = makeCellEvidenceCollector({ repoRoot, stagingRoot, platform: process.platform })
  }
  const result = await runHistoryE2E({
    groupArg,
    repoRoot,
    env: process.env,
    platform: process.platform,
    deps: {
      fs,
      spawnSync,
      roundFactory: (opts) => beginLaunchRound(opts),
      makeRunId: () => randomUUID(),
      summarizeRound,
      scanLedger: (attemptsPath, expectedRunId) => scanLedgerLaunches(attemptsPath, expectedRunId),
      ...(onCellEvidence ? { onCellEvidence } : {})
    }
  })
  if (onCellEvidence) {
    try {
      recordNotRunCells({
        stagingRoot,
        planned: planCells(groupArg),
        executed: result.results ?? [],
        reason: '本格未启动（构建前红或前一格失败停止）——not_run 记账，不造摘要'
      })
    } catch (err) {
      console.error(`[history-e2e] 未启动格记账失败（不影响退出码，回执缺失由末尾 CI 完整性检查独立判红）：${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (result.ok) {
    console.log(`[history-e2e] 全格判绿：runId=${result.runId} 格数=${result.results.length}`)
    for (const cell of result.results) {
      console.log(`[history-e2e]   ${cell.cell} run=${cell.titles?.run.length ?? 0} skip=${cell.titles?.skip.length ?? 0} 证据=${cell.evidenceDir}`)
    }
    console.log(`[history-e2e] 建包根留置（本轮已结束、证据已留后按名人工释放）：${result.buildRoot}/${result.runId}`)
    console.log(`[history-e2e] 证据基目录：${result.evidenceBase}`)
    process.exitCode = 0
  } else {
    console.error(`[history-e2e] 失败（退出码 ${result.code}）${result.cell ? `组=${result.group} 档=${result.phase} 格=${result.cell}` : ''}${result.childStatus !== undefined && result.childStatus !== null ? ` 子码=${result.childStatus}` : ''}`)
    for (const reason of result.reasons ?? []) console.error(`[history-e2e]   - ${reason}`)
    for (const evidenceError of result.evidenceErrors ?? []) console.error(`[history-e2e]   取件异常（单列）: ${evidenceError}`)
    for (const title of result.failingTitles ?? []) console.error(`[history-e2e]   首败相关标题：${title}`)
    if (result.evidenceDir !== undefined) console.error(`[history-e2e]   证据目录：${result.evidenceDir}`)
    if (result.pwJsonPath !== undefined) console.error(`[history-e2e]   pw.json：${result.pwJsonPath}`)
    if (result.attemptsPath !== undefined) console.error(`[history-e2e]   启动账本：${result.attemptsPath}`)
    console.error(`[history-e2e] 建包根保留（不删除不认领；按名人工核对后处置）：${result.buildRoot}${result.runId ? `/${result.runId}` : ''}`)
    process.exitCode = result.code
  }
}

// 主守卫（同 ci-e2e-evidence.mjs）：导出面（装配映射）供单测导入，导入不触发
// CLI；直接执行本件才运行。
if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main()
}
