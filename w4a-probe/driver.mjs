#!/usr/bin/env node
/**
 * [④A W4A] Windows 单实例锁首探针·驱动主件（编排、副本构建、启动矩阵、回执组装）。
 *
 * 实现规格＝仓外 ~/synapse-archive/scripts-audits/20261205-w4a-win-run/IMPL-SPEC.md
 * （判读契约=20261205-w4a-prep/judge-receipts.mjs，schema synapse-w4a-receipt/1）。
 * argv 深对账判据已按 run 47510481589 实测固化（SPEC §5 D1/D2，判读件承载）；
 * 本件仍原样记录三份 argv（父 spawnArgs／A′ process.argv／A 收到的
 * second-instance 原始 argv）与 argvMapping 说明，不承载判读。
 *
 * 用法：
 *   node w4a-probe/driver.mjs                 —— 实跑（要求 win32；workflow 内执行）
 *   node w4a-probe/driver.mjs --run-id=w4a-YYYYMMDD-8hex
 *   node w4a-probe/driver.mjs --dry-plan      —— 计划面（Linux 可跑）：打印两形态
 *       目录布局、canonical argv、env 键清单与预检结果；不 spawn、不建 C:\、退出 0。
 *
 * 纪律（IMPL-SPEC §0/§2.6）：禁全局 kill/进程扫描/自动清理——只操作本轮自有句柄；
 * C:\w4a-runs 原件记名保留不删；回执＋逐实例原始回执＋stderr 收集到 <checkout>\w4a-out；
 * errors 非空⇒退出非 0（回执仍写、仍上传）。
 */
import { createRequire } from 'node:module'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname, join as hostJoin, relative as hostRelative, sep as hostSep, isAbsolute as hostIsAbsolute, resolve as pathResolve } from 'node:path'
import { win32 as winPath } from 'node:path'
import { fileURLToPath } from 'node:url'
import { childRealExit, closePWApp, lexicallyWithin, normKey, pollReport, readReport, sha256File, spawnDirect, winIdentitySnapshot } from './probe-lib.mjs'

const DRIVER_DIR = pathResolve(dirname(fileURLToPath(import.meta.url)))
const CHECKOUT = pathResolve(DRIVER_DIR, '..')
// checkout 侧路径一律宿主 path（dry-plan 在 Linux 也要真实预检）；privateRoot 计划面
// 一律 win32 字符串（回执判读按 path.win32 词法边界——judge 同口径）
// [返工缺陷 1] 产物包 "type":"module"——夹具为 ESM 源（.mjs），装为副本 out/main/index.js 后按 ESM 执行
const FIXTURE_SRC = hostJoin(DRIVER_DIR, 'fixture-entry.mjs')
const OUT_DIR = hostJoin(CHECKOUT, 'w4a-out')
const EXECUTED_ENTRY = 'out/main/index.js'
const PRODUCT_MAIN_FILE = 'index.product.js'
const PRIVATE_ROOT_BASE = 'C:\\w4a-runs'
// 副本 node_modules 排除面（运行时绝不 require；main 外置依赖 better-sqlite3 等必须
// 保留——IMPL-SPEC §2.3.2）
const EXCLUDED_MODULES = ['electron', 'playwright', 'playwright-core', '@playwright']
// 实例 env 键清单（SPEC §5 父进程下发＋子进程专用变量；IMPL-SPEC §2.4）
const INSTANCE_ENV_KEYS = [
  'SYNAPSE_W4A_RUN_ID', 'SYNAPSE_W4A_ROLE', 'SYNAPSE_W4A_ATTEMPT_ID',
  'SYNAPSE_W4A_EXPECTED_USER_DATA', 'SYNAPSE_W4A_REPORT', 'SYNAPSE_W4A_PRIVATE_ROOT',
  'SYNAPSE_W4A_PRODUCT_MAIN', 'SYNAPSE_W4A_ORIGINAL_SHA256',
  'SYNAPSE_USER_DATA', 'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA'
]
const FORMS = ['script', 'package']
const ROLE_TAG = { A: 'a', B: 'b', NEG: 'neg', APRIME: 'aprime' }
const ROLES = Object.keys(ROLE_TAG)
// 实物受控目录（judge：NEG 实物＝a；B＝b）；声明预期（NEG＝b——反例）；APPDATA 指向
const ROLE_PROFILE = { A: 'a', B: 'b', NEG: 'a', APRIME: 'a' }, ROLE_EXPECTED = { A: 'a', B: 'b', NEG: 'b', APRIME: 'a' }, ROLE_ENVDIR = { A: 'a', B: 'b', NEG: 'a', APRIME: 'a' }
const RUN_ID_RE = /^w4a-\d{8}-[0-9a-f]{8}$/

/** 用例体失败（IMPL-SPEC §2.6 首败保全：firstBodyError 恒居首，收尾失败不得覆盖）。 */
class BodyError extends Error {}
const failBody = (msg) => { throw new BodyError(msg) }

/** [返工 R2-2] w4a-out 归档目标词法归属核验（宿主 path 语义——实跑 win32 与判读件
 *  词法口径一致；拒 `..` 上跳、相对逃逸、同名前缀兄弟）：目标必须落在 OUT_DIR 内，
 *  否则抛 BodyError（调用面均有 try/catch 入账）。 */
function outPathInArchive(...segs) {
  const target = hostJoin(OUT_DIR, ...segs)
  const rel = hostRelative(OUT_DIR, target)
  if (rel !== '' && (rel === '..' || rel.startsWith(`..${hostSep}`) || hostIsAbsolute(rel))) failBody(`归档目标越出 w4a-out（词法边界）：${JSON.stringify(target)}`)
  return target
}

const mkHex = () => randomBytes(4).toString('hex')
const mkRunId = () => `w4a-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${mkHex()}`

/** 每形态目录布局（IMPL-SPEC §2.2；win32 字符串面——dry-plan 与实跑单源）。 */
function planFormPaths(privateRoot, form) {
  const base = winPath.join(privateRoot, form)
  const col = winPath.join(privateRoot, `${form}-col`)
  const receipts = winPath.join(base, 'receipts')
  return {
    col,
    base,
    profiles: { a: winPath.join(base, 'profiles', 'a'), b: winPath.join(base, 'profiles', 'b') },
    env: { a: winPath.join(base, 'env-a'), b: winPath.join(base, 'env-b') },
    business: Object.fromEntries(ROLES.map((r) => [r, winPath.join(base, 'business', ROLE_TAG[r])])),
    tmp: Object.fromEntries(ROLES.map((r) => [r, winPath.join(base, 'tmp', ROLE_TAG[r])])),
    receipts,
    report: Object.fromEntries(ROLES.map((r) => [r, winPath.join(receipts, `probe-${ROLE_TAG[r]}.json`)])),
    productMainAbs: winPath.join(col, 'out', 'main', PRODUCT_MAIN_FILE)
  }
}

/** 约定调用形态（SPEC §3：判读按完整参数数组对账，约定入口外位置参数一律拒绝）。 */
function canonicalArgv(form, profileDir, attemptId) {
  return [
    `--user-data-dir=${profileDir}`,
    `--synapse-lock-probe-attempt=${attemptId}`,
    form === 'script' ? EXECUTED_ENTRY : '.'
  ]
}

/** base＝process.env 剥 SYNAPSE_G0_/SYNAPSE_T3_（照 W 树 probe.ts:149-170——锁观测
 *  依赖非受控 main；IMPL-SPEC §2.4）。 */
function baseEnv() {
  const out = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (/^SYNAPSE_G0_/.test(k) || /^SYNAPSE_T3_/.test(k)) continue
    out[k] = String(v)
  }
  return out
}

/** 八份实例同构 env（仅值不同；IMPL-SPEC §2.4）。键值映射表见下——与 INSTANCE_ENV_KEYS
 *  同名单（SPEC §5 父进程下发清单），子进程专用变量单列。 */
const W4A_ENV_FROM = {
  SYNAPSE_W4A_RUN_ID: 'runId',
  SYNAPSE_W4A_ROLE: 'role',
  SYNAPSE_W4A_ATTEMPT_ID: 'attemptId',
  SYNAPSE_W4A_EXPECTED_USER_DATA: 'expected',
  SYNAPSE_W4A_REPORT: 'reportPath',
  SYNAPSE_W4A_PRIVATE_ROOT: 'privateRoot',
  SYNAPSE_W4A_PRODUCT_MAIN: 'productMain',
  SYNAPSE_W4A_ORIGINAL_SHA256: 'originalSha'
}
function instanceEnv(base, o) {
  const out = { ...base, SYNAPSE_USER_DATA: o.businessDir, TEMP: o.tmpDir, TMP: o.tmpDir, APPDATA: o.envDir, LOCALAPPDATA: o.envDir }
  for (const [k, f] of Object.entries(W4A_ENV_FROM)) out[k] = o[f]
  return out
}

/** 实跑预检（IMPL-SPEC §2.1/§2.2；未过＝零启动，原因进回执 errors）。 */
function assertRealPreflight() {
  const problems = []
  if (process.platform !== 'win32') problems.push(`实跑要求 process.platform==='win32'，实际 ${process.platform}`)
  try {
    const pkg = JSON.parse(readFileSync(hostJoin(CHECKOUT, 'package.json'), 'utf-8'))
    if (pkg.name !== 'synapse') problems.push(`checkout package.json name 应为 synapse，实际 ${JSON.stringify(pkg.name)}`)
    if (pkg.main !== EXECUTED_ENTRY) problems.push(`checkout package.json main 应为 ${EXECUTED_ENTRY}，实际 ${JSON.stringify(pkg.main)}`)
  } catch (e) {
    problems.push(`checkout package.json 不可读：${e instanceof Error ? e.message : String(e)}`)
  }
  if (!existsSync(hostJoin(CHECKOUT, EXECUTED_ENTRY))) problems.push('checkout out/main/index.js 缺失（先 npm run build）')
  if (!existsSync(FIXTURE_SRC)) problems.push('夹具源 w4a-probe/fixture-entry.mjs 缺失')
  let electronExe = null
  try {
    // 与 PW 1.62 同源解析（PW 不传 executablePath 时 require('electron/index.js')——
    // 已核 playwright-core 源码；从 checkout node_modules 解析，与 options.cwd 无关）
    electronExe = createRequire(import.meta.url)('electron/index.js')
    if (!/electron\.exe$/i.test(electronExe) || !existsSync(electronExe)) problems.push(`electron exe 无效或不存在：${electronExe}`)
  } catch (e) {
    problems.push(`electron exe 解析失败：${e instanceof Error ? e.message : String(e)}`)
  }
  if (problems.length > 0) failBody(`驱动预检未过（零启动——SPEC §1）：${problems.join('；')}`)
  return electronExe
}

/** 探针副本构建（IMPL-SPEC §2.3，每形态一份）。 */
function buildProbeCopy(form, plan) {
  mkdirSync(plan.col, { recursive: true })
  cpSync(hostJoin(CHECKOUT, 'package.json'), winPath.join(plan.col, 'package.json'))
  cpSync(hostJoin(CHECKOUT, 'out'), winPath.join(plan.col, 'out'), { recursive: true })
  const nmSrc = hostJoin(CHECKOUT, 'node_modules')
  cpSync(nmSrc, winPath.join(plan.col, 'node_modules'), {
    recursive: true,
    filter: (src) => !EXCLUDED_MODULES.some((m) => src === hostJoin(nmSrc, m))
  })
  const originalSha = sha256File(hostJoin(CHECKOUT, 'out', 'main', 'index.js'))
  const copyMain = winPath.join(plan.col, EXECUTED_ENTRY)
  renameSync(copyMain, plan.productMainAbs) // 字节原样迁移
  if (sha256File(plan.productMainAbs) !== originalSha) failBody('副本旁路 main 迁移后 sha256 不符（原档构建对应关系破坏）')
  copyFileSync(FIXTURE_SRC, copyMain) // 固定观测入口装到副本原层级位置
  return { originalSha }
}

/** 私有根与受控目录身份核对（IMPL-SPEC §2.2；任一不符＝零启动）。 */
function prepareIdentity(plan, privateRoot) {
  const dirs = [plan.col, plan.profiles.a, plan.profiles.b, plan.env.a, plan.env.b, plan.receipts,
    ...ROLES.map((r) => plan.business[r]), ...ROLES.map((r) => plan.tmp[r])]
  for (const d of dirs) mkdirSync(d, { recursive: true })
  const rootSnap = winIdentitySnapshot(privateRoot)
  if (rootSnap === null) failBody(`私有根不是真实目录（或经链接/junction）：${privateRoot}——零启动（SPEC §1.4）`)
  const reals = { privateRoot: rootSnap.real }
  for (const d of dirs) {
    const snap = winIdentitySnapshot(d)
    if (snap === null) failBody(`预建目录不是真实目录（或经链接/junction）：${d}——零启动`)
    // 词法边界：声明路径与实测 realpath 都须在本轮私有根内（junction 越界在此现形）
    if (!lexicallyWithin(privateRoot, d) || !lexicallyWithin(privateRoot, snap.real)) {
      failBody(`预建目录越出本轮私有根（词法边界/junction 越界）：${d}→${snap.real}——零启动`)
    }
    reals[d] = snap.real
  }
  // 互异按规范化键（win32.resolve＋小写——复判阻断 2；同名前缀兄弟由词法边界拒）
  const groups = [[plan.profiles.a, plan.profiles.b], ROLES.map((r) => plan.business[r]), ROLES.map((r) => plan.tmp[r])]
  for (const g of groups) {
    if (new Set(g.map(normKey)).size !== g.length) failBody(`受控目录规范化键不互异：${JSON.stringify(g)}——零启动`)
  }
  return { realDirectory: true, noJunctionEscape: true, reals }
}

/** argvMapping.note：由驱动从实测三数组自动生成（IMPL-SPEC §2.6——不手工编造）。 */
const exeDesc = (p, exe) => p === exe
  ? `与 electronExe 逐字一致：${JSON.stringify(p)}`
  : (/electron\.exe$/i.test(p) ? `以 electron.exe 结尾（≠electronExe 记录串 ${JSON.stringify(exe)}）：${JSON.stringify(p)}` : `不以 electron.exe 结尾：${JSON.stringify(p)}`)
function describeArgvMapping({ spawnArgs, processArgv, secondArgv, electronExe }) {
  const parts = [`父 spawnArgs（invokedArgv，不含 exe）共 ${spawnArgs.length} 项＝受控 user-data-dir 参数＋attempt 标记＋约定入口`]
  const pa = Array.isArray(processArgv) && processArgv.length > 0
  const i = pa ? spawnArgs.map((a) => processArgv.indexOf(a)) : [-1, -1, -1]
  const ordered = i[0] !== -1 && i[1] === i[0] + 1 && i[2] === i[1] + 1
  parts.push(pa
    ? `A′ processArgv[0]=${exeDesc(processArgv[0], electronExe)}；约定三参数出现位置=[user-data-dir:${i[0]}, attempt:${i[1]}, 入口:${i[2]}]${ordered ? '（相邻且顺序保持）' : ''}`
    : 'A′ processArgv 未取得（该实例未完成）')
  const sa = Array.isArray(secondArgv) && secondArgv.length > 0
  const same = sa && pa && secondArgv.length === processArgv.length && secondArgv.every((v, k) => v === processArgv[k])
  parts.push(sa
    ? `A 收到的 second-instance argv[0]=${exeDesc(secondArgv[0], electronExe)}，${same ? '与 A′ processArgv 逐元素相等' : `与 A′ processArgv 不逐元素相等（长度 ${secondArgv.length} vs ${pa ? processArgv.length : '未知'}；首项分别为 ${JSON.stringify(secondArgv[0])} / ${JSON.stringify(pa ? processArgv[0] : null)}）`}`
    : 'A 收到的 second-instance argv 未取得（A′ 未完成或 A 未在运行）')
  return `Windows 实际映射（原样记录，不剥离字段；深对账判据已按 run 47510481589 实测固化＝SPEC §5 D1/D2，判读件承载）：${parts.join('；')}。`
}

/** PW 实例收尾的 code/signal 期望核对（IMPL-SPEC §2.5：A/B 正常收尾固定 code=0）。 */
function requireCleanClose(exit, role) {
  if (!(exit.code === 0 && exit.signal === null && exit.state === 'exit-proven')) failBody(`${role} 收尾应真实 code=0 无信号 exit-proven，实际 ${JSON.stringify(exit)}`)
}

/** [返工缺陷 3] A/B 收尾证实退出后重读回执取 businessDirSeen 终值并断言＝本实例
 *  私有业务库目录（judge:310 判据；A/B 走 app.exit 不发 before-quit，夹具终值在
 *  process 'exit' 同步终写——本机探针 P2 实测）。仅取该字段，其余字段语义不变。 */
async function requireBusinessDirSeen(reportPath, businessDir, role) {
  const final = await readReport(reportPath)
  if (final === null || final.businessDirSeen !== businessDir) failBody(`${role} 收尾后回执 businessDirSeen 终值应＝私有业务库目录 ${JSON.stringify(businessDir)}，实际 ${JSON.stringify(final === null ? null : final.businessDirSeen)}`)
  return final.businessDirSeen
}

/** A/B PW 启动单源（IMPL-SPEC §2.5；两实例同构）：launch（不传 executablePath）→
 *  登记持有→stderr 挂接→回执谓词轮询→PID/shellPid 对账→首窗分立断言。 */
async function launchAndObserve(electron, o) {
  // [首跑实证 2026-12-05 run 47507154776] Windows runner 冷启动下 Electron main 引导
  // 可超 45s（1GB 新拷贝 node_modules＋Defender 首载扫描放大）——轮询期间回执文件
  // 尚未出现、退出时才以完整终态落盘；各级预算放宽到分钟级，矩阵机制本身首跑已证对。
  const app = await electron.launch({ args: o.argv, cwd: o.cwd, env: o.env, timeout: 240_000 })
  // [返工缺陷 6] launch resolve 后、任何观察 await 之前先经回调登记持有——poll/PID
  // 对账/首窗任一抛错时实例仍可被 finally 收尾（锁持有进程不得拖到 workflow 超时）
  o.onLaunched(app)
  o.onProcess(app.process())
  const rep = await pollReport(o.reportPath, o.predicate, { label: o.label, timeoutMs: 600_000 })
  const mainPid = await app.evaluate(() => process.pid)
  if (rep.pid !== mainPid) failBody(`${o.role} 回执 PID 应=真实 main PID：回执 ${rep.pid}≠evaluate ${mainPid}`)
  const shellPid = app.process().pid
  if (!Number.isInteger(shellPid) || shellPid === rep.pid) failBody(`${o.role} shellPid 应存在且≠pid（Windows PW shell=true 壳 PID）：${shellPid}/${rep.pid}`)
  const win = await assertFirstWindow(app, o.role)
  return { app, rep, shellPid, wm: win.wm, window: win.window }
}

/** A/B 共用回执谓词（§2.5：恰一次委托、result=true、单窗、零唤起；B 用同一严格谓词
 *  ——规格允许 B「可不含 secondInstance」，含者为更严口径）。 */
const pwPredicate = (runId, role, attemptId) => (r) =>
  r.runId === runId && r.role === role && r.attemptId === attemptId && r.importedMain === true &&
  r.lockObserved.called === 1 && r.lockObserved.result === true && r.lockObserved.matchedExpected === true &&
  r.stage === 'main-loaded' && r.windowsCreated === 1 && r.secondInstanceCount === 0

/** 首窗可见性＋实字分立断言（IMPL-SPEC §2.5；返工 ⑦ 口径）。 */
async function assertFirstWindow(appRef, role) {
  const page = await appRef.firstWindow()
  await appRef.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.show() })
  const wm = page.locator('.wordmark')
  await wm.waitFor({ state: 'visible', timeout: 120_000 })
  const text = await wm.textContent()
  if (text !== 'Synapse') failBody(`${role} 首窗实字应恰为 Synapse，实际 ${JSON.stringify(text)}`)
  return { page, wm, window: { visible: true, text } }
}

/** role 级回执记录拼装（receipt-schema.md role 级表；控制组 JSON 同形状）。 */
function buildRoleRecord(o) {
  const rep = o.rep
  const record = {
    role: o.role,
    runId: o.runId,
    attemptId: rep.attemptId,
    pid: rep.pid,
    shellPid: o.shellPid ?? null,
    spawnPid: o.spawnPid ?? null,
    handleHeldFromSpawn: o.handleHeld ?? null,
    reportPath: o.reportPath,
    invokedArgv: o.invokedArgv,
    processArgv: rep.processArgv,
    cwd: o.cwd,
    expectedUserData: rep.expectedUserData,
    userDataSeen: rep.userDataSeen,
    userDataAtCall: rep.userDataAtCall, identityMatched: rep.identityMatched,
    businessDir: o.businessDir,
    // [返工缺陷 3] A/B 取收尾后重读回执的终值（采样点＝process 'exit' 同步终写）；
    // NEG/A′ 无 override，用夹具回执值（NEG 结构性 null、A′＝before-quit 采样＝a）
    businessDirSeen: o.businessDirSeen ?? rep.businessDirSeen,
    businessDirReal: o.businessReal, tmpDir: o.tmpDir,
    tmpDirSeen: rep.tmpDirSeen, tmpDirReal: o.tmpReal,
    lockObserved: { ...rep.lockObserved }, // 夹具回执同四键（called/result/matchedExpected/delegatedOriginal）
    windowsCreated: rep.windowsCreated,
    // 角色快照时机（IMPL-SPEC §2.5.6）：A=A′ 前值、B=关闭前终值、NEG/A′=自身回执
    secondInstanceCount: o.snapshot ? o.snapshot.secondInstanceCount : rep.secondInstanceCount,
    secondInstanceArgv: o.snapshot ? o.snapshot.secondInstanceArgv : rep.secondInstanceArgv,
    productQuitObserved: rep.productQuitObserved,
    importedMain: rep.importedMain, loadedMain: rep.loadedMain,
    appPath: rep.appPath, appName: rep.appName, isPackaged: rep.isPackaged,
    stage: rep.stage, exitReason: rep.exitReason, exit: o.exit,
    // 取得窗的 A/B＝可见性＋实字两断言分立（返工 ⑦）；NEG/A′ 不记可见性键、文本 null
    ...(o.window ? { firstWindowVisible: o.window.visible, firstWindowText: o.window.text } : { firstWindowText: null })
  }
  return record
}

/** 单形态全矩阵（§2.5：A→B→NEG→A′→关 A/B）。[返工缺陷 4] 体内任何失败先经
 *  sink.recordBody 取 seq 再进 finally 收尾（保证收尾失败 seq 全大于首败 seq，
 *  首败保全契约）；失败返回 null，成功返回 run 级记录。 */
async function runForm(form, ctx, sink) {
  const { runId, privateRoot, electronExe } = ctx
  let result = null
  let plan = null
  let appA, appB
  const children = []
  const exitFields = {}
  const stderr = Object.fromEntries(ROLES.map((r) => [r, []]))
  // [首跑实证补遗] 首跑 A 的 stderr 仅 43 字节（夹具 console.error 未达）——补挂 stdout，
  // 双流入档供下次诊断（Electron 主进程日志面随版本/平台有差）
  const stdout = Object.fromEntries(ROLES.map((r) => [r, []]))
  const attachLogs = (role, proc) => { proc?.stderr?.on('data', (c) => stderr[role].push(c)); proc?.stdout?.on('data', (c) => stdout[role].push(c)) }
  try {
    plan = planFormPaths(privateRoot, form)
    const { originalSha } = buildProbeCopy(form, plan)
    const identity = prepareIdentity(plan, privateRoot)
    const base = baseEnv()
    const attemptIds = Object.fromEntries(ROLES.map((r) => [r, `${ROLE_TAG[r]}-${mkHex()}`]))
    const roleEnv = Object.fromEntries(ROLES.map((r) => [r, instanceEnv(base, {
      role: r, runId, attemptId: attemptIds[r], expected: plan.profiles[ROLE_EXPECTED[r]],
      reportPath: plan.report[r], privateRoot, productMain: plan.productMainAbs, originalSha,
      businessDir: plan.business[r], tmpDir: plan.tmp[r], envDir: plan.env[ROLE_ENVDIR[r]]
    })]))
    const invoked = Object.fromEntries(ROLES.map((r) => [r, canonicalArgv(form, plan.profiles[ROLE_PROFILE[r]], attemptIds[r])]))

    let wmA, repA, repB, repNeg, repAp, repAFinal
    let shellPidA = null, shellPidB = null, negChildPid = null, aprimeChildPid = null
    let snapshotA = null, snapshotB = null, firstWindowA = null, firstWindowB = null
    let windowVisibleAFinal = null, windowTextAFinal = null, businessDirSeenA = null, businessDirSeenB = null

    // ── A（profile a；PW 启动——IMPL-SPEC §2.1，不传 executablePath）
    const { _electron } = await import('playwright')
    const a = await launchAndObserve(_electron, {
      role: 'A', argv: invoked.A, cwd: plan.col, env: roleEnv.A, reportPath: plan.report.A,
      onLaunched: (app) => { appA = app }, // [返工缺陷 6] launch 后先登记持有再观察
      onProcess: (p) => attachLogs('A', p),
      predicate: pwPredicate(runId, 'A', attemptIds.A),
      label: 'A 应恰一次委托、lockResult=true（回执实测）、单窗'
    })
    repA = a.rep; shellPidA = a.shellPid; firstWindowA = a.window; wmA = a.wm

    // ── B（profile b；A 保持运行）
    const b = await launchAndObserve(_electron, {
      role: 'B', argv: invoked.B, cwd: plan.col, env: roleEnv.B, reportPath: plan.report.B,
      onLaunched: (app) => { appB = app },
      onProcess: (p) => attachLogs('B', p),
      predicate: pwPredicate(runId, 'B', attemptIds.B),
      label: 'B 应独立委托、lockResult=true、零唤起'
    })
    repB = b.rep; shellPidB = b.shellPid; firstWindowB = b.window
    if ((await readReport(plan.report.A))?.secondInstanceCount !== 0) failBody('B（异受控目录）不得唤起 A')

    // ── NEG（实际 a、声明预期 b；直启——IMPL-SPEC §2.1）
    const neg = spawnDirect({ executable: electronExe, argv: invoked.NEG, cwd: plan.col, env: roleEnv.NEG, timeoutMs: 600_000 })
    children.push(neg.child)
    negChildPid = neg.child.pid
    attachLogs('NEG', neg.child)
    const negExit = await neg.exited
    if (negExit.killedByTimeout) failBody(`NEG 超时被杀（不是「未得锁」）：${JSON.stringify(negExit)}`)
    if (!(negExit.code === 2 && negExit.signal === null)) failBody(`NEG 应夹具退出 2 无信号，实际 ${JSON.stringify(negExit)}`)
    exitFields.NEG = { code: negExit.code, signal: negExit.signal, state: 'exit-proven', killedByTimeout: false }
    repNeg = await pollReport(plan.report.NEG, (r) =>
      r.runId === runId && r.role === 'NEG' && r.attemptId === attemptIds.NEG &&
      r.stage === 'prelock-userdata-mismatch' && r.exitReason === 'prelock-userdata-mismatch' &&
      r.lockObserved.called === 0 && r.lockObserved.result === null && r.importedMain === false &&
      r.businessDirSeen === null,
      { label: 'NEG 回执应落盘且为零调用终帧（产品加载前退出）', timeoutMs: 600_000 })
    if (repNeg.pid !== neg.child.pid) failBody(`NEG 回执 PID 应=父 spawn 子 PID：${repNeg.pid}≠${neg.child.pid}`)
    if ((await readReport(plan.report.A))?.secondInstanceCount !== 0) failBody('NEG 期间 A 不得被唤起')

    // ── A′（同 a；直启，父自 spawn 起持有句柄）
    const aBefore = await readReport(plan.report.A)
    if (aBefore === null || aBefore.secondInstanceCount !== 0 || aBefore.secondInstanceArgv !== null) failBody('A′ 前 A 回执应零唤起（count=0 且 argv=null）')
    snapshotA = { secondInstanceCount: aBefore.secondInstanceCount, secondInstanceArgv: aBefore.secondInstanceArgv }
    const aprime = spawnDirect({ executable: electronExe, argv: invoked.APRIME, cwd: plan.col, env: roleEnv.APRIME, timeoutMs: 600_000 })
    children.push(aprime.child)
    aprimeChildPid = aprime.child.pid
    attachLogs('APRIME', aprime.child)
    repAp = await pollReport(plan.report.APRIME, (r) =>
      r.runId === runId && r.role === 'APRIME' && r.attemptId === attemptIds.APRIME && r.importedMain === true &&
      r.lockObserved.called === 1 && r.lockObserved.result === false && r.productQuitObserved === true &&
      r.exitReason === 'single-instance-lock-false' && r.businessDirSeen === plan.profiles.a &&
      r.windowsCreated === 0 && r.secondInstanceCount === 0,
      { label: 'A′ 应恰一次真实 false（回执实测）、走产品 quit、落 exitReason 且 businessDirSeen＝受控目录 a', timeoutMs: 600_000 })
    if (repAp.pid !== aprime.child.pid) failBody(`A′ 回执 PID 应=父 spawn 子 PID：${repAp.pid}≠${aprime.child.pid}`)
    const apExit = await aprime.exited
    if (apExit.killedByTimeout) failBody(`A′ 超时被杀（不是「未得锁」）：${JSON.stringify(apExit)}`)
    if (!(apExit.code === 0 && apExit.signal === null)) failBody(`A′ 应真实 code=0 signal=null，实际 ${JSON.stringify(apExit)}`)
    exitFields.APRIME = { code: apExit.code, signal: apExit.signal, state: 'exit-proven', killedByTimeout: false }
    // A 终帧：second-instance 恰 0→1、argv 含 A′ attempt 标记（来源证明）
    repAFinal = await pollReport(plan.report.A, (r) =>
      r.secondInstanceCount === 1 && Array.isArray(r.secondInstanceArgv) &&
      r.secondInstanceArgv.includes(`--synapse-lock-probe-attempt=${attemptIds.APRIME}`),
      { label: 'A 应恰 0→1 收到 A′ 唤起且 argv 含其 attempt 标记', timeoutMs: 600_000 })
    await wmA.waitFor({ state: 'visible', timeout: 120_000 })
    windowVisibleAFinal = true
    windowTextAFinal = await wmA.textContent()
    if (windowTextAFinal !== 'Synapse') failBody(`A′ 后 A 窗实字应保持 Synapse，实际 ${JSON.stringify(windowTextAFinal)}`)

    // ── 关 A/B（B 关闭前终值快照＝含 A′ 之后——SPEC §5「B 全程 0」）
    const bFinal = await readReport(plan.report.B)
    if (bFinal === null || bFinal.secondInstanceCount !== 0 || bFinal.secondInstanceArgv !== null) failBody('B（关闭前终帧）应全程零唤起')
    snapshotB = { secondInstanceCount: bFinal.secondInstanceCount, secondInstanceArgv: bFinal.secondInstanceArgv }
    exitFields.A = await closePWApp(appA)
    requireCleanClose(exitFields.A, 'A')
    // [返工缺陷 3] A/B 收尾证实退出后重读回执取 businessDirSeen 终值（采样点＝
    // process 'exit' 同步终写）；仅取该字段，stage/second-instance 快照语义不变
    businessDirSeenA = await requireBusinessDirSeen(plan.report.A, plan.business.A, 'A')
    exitFields.B = await closePWApp(appB)
    requireCleanClose(exitFields.B, 'B')
    businessDirSeenB = await requireBusinessDirSeen(plan.report.B, plan.business.B, 'B')

    const mk = (role, o) => buildRoleRecord({
      role, runId, rep: o.rep, shellPid: o.shellPid ?? null, spawnPid: o.spawnPid ?? null,
      handleHeld: o.handleHeld ?? null, reportPath: plan.report[role], invokedArgv: invoked[role],
      cwd: plan.col, businessDir: plan.business[role], tmpDir: plan.tmp[role],
      businessReal: identity.reals[plan.business[role]], tmpReal: identity.reals[plan.tmp[role]], businessDirSeen: o.businessDirSeen ?? null,
      exit: exitFields[role] ?? null, window: o.window ?? null, snapshot: o.snapshot ?? null
    })
    result = {
      entryForm: form,
      privateRoot,
      root: plan.col,
      cwd: plan.col,
      electronExe,
      rootIdentity: { realDirectory: identity.realDirectory, noJunctionEscape: identity.noJunctionEscape },
      argvMapping: {
        recorded: true,
        note: describeArgvMapping({
          spawnArgs: invoked.APRIME,
          processArgv: repAp?.processArgv ?? null,
          secondArgv: repAFinal?.secondInstanceArgv ?? null,
          electronExe
        })
      },
      profiles: { a: plan.profiles.a, b: plan.profiles.b, distinctRealPaths: true },
      entry: {
        form,
        executedEntry: EXECUTED_ENTRY,
        productMain: `out/main/${PRODUCT_MAIN_FILE}`,
        resolvedVia: form === 'script' ? 'script-arg' : 'package-main',
        originalBuildSha256: originalSha
      },
      attempts: {
        A: mk('A', { rep: repA, shellPid: shellPidA, window: firstWindowA, snapshot: snapshotA, businessDirSeen: businessDirSeenA }),
        B: mk('B', { rep: repB, shellPid: shellPidB, window: firstWindowB, snapshot: snapshotB, businessDirSeen: businessDirSeenB }),
        NEG: mk('NEG', { rep: repNeg, spawnPid: negChildPid, handleHeld: true }),
        APRIME: mk('APRIME', { rep: repAp, spawnPid: aprimeChildPid, handleHeld: true })
      },
      aFinalAfterAprime: {
        secondInstanceCount: repAFinal.secondInstanceCount,
        secondInstanceArgv: repAFinal.secondInstanceArgv,
        windowsCreated: repAFinal.windowsCreated,
        windowVisible: windowVisibleAFinal,
        windowText: windowTextAFinal
      }
    }
  } catch (e) {
    // [返工缺陷 4] catch 先于 finally 执行：体内失败先取得 seq，finally 里追加的
    // 收尾失败 seq 必大于首败 seq（首败保全：cleanupErrors.seq 全部＞首败 seq）
    sink.recordBody(`${form} 栏：${e instanceof Error ? e.message : String(e)}`)
    console.error(`[w4a] ${form} 栏用例体失败`, e)
  } finally {
    // 收尾安全网（不全局杀——只对本轮自有实例）：观察中途失败时 A/B 已在 launch 后
    // 经 onLaunched 登记，此处仍按 §2.5.5 app.exit 路径收尾（禁 app.close()）；直启
    // 子进程未退出的发终止信号并等真实退出。
    if (plan !== null) {
      for (const [role, appRef] of [['A', appA], ['B', appB]]) {
        if (!appRef || exitFields[role]) continue
        try {
          // [返工 R2-3] 收尾结果立即入账：closePWApp 正常返回的非干净收尾
          //（killed-on-timeout／非零码／有信号）不得随局部变量消失
          const ev = exitFields[role] = await closePWApp(appRef)
          if (!(ev.code === 0 && ev.signal === null && ev.state === 'exit-proven' && ev.killedByTimeout === false)) sink.pushCleanup(`${form}/${role} 安全网收尾非干净退出：${JSON.stringify(ev)}`)
        } catch (e) {
          exitFields[role] = { code: null, signal: null, state: 'initiated-no-handle', killedByTimeout: false }
          sink.pushCleanup(`${form}/${role} 收尾关闭失败：${e instanceof Error ? e.message : String(e)}`)
        }
      }
      for (const child of children) {
        try {
          if (child.exitCode === null && child.signalCode === null) child.kill()
          await childRealExit(child)
        } catch (e) {
          sink.pushCleanup(`${form} 直启子进程退出边界未证明：${e instanceof Error ? e.message : String(e)}`)
        }
      }
      sink.collected.push({ form, stderr, stdout, reports: plan.report })
    }
  }
  return result
}

/** 归档到 <checkout>\w4a-out（workflow 上传面；IMPL-SPEC §2.6）：逐实例原始回执＋
 *  stderr/stdout 双流；回执本身由调用方最后写。C:\w4a-runs 原件记名保留不删。 */
function archiveArtifacts(sink) {
  mkdirSync(OUT_DIR, { recursive: true })
  for (const item of sink.collected) {
    for (const role of ROLES) {
      try {
        writeFileSync(outPathInArchive(`${item.form}-${role}-stderr.log`), Buffer.concat(item.stderr[role]))
        writeFileSync(outPathInArchive(`${item.form}-${role}-stdout.log`), Buffer.concat(item.stdout[role]))
      } catch (e) {
        sink.pushCleanup(`${item.form}/${role} 日志流归档失败：${e instanceof Error ? e.message : String(e)}`)
      }
      try {
        copyFileSync(item.reports[role], outPathInArchive(`${item.form}-${role}-report.json`))
      } catch (e) {
        sink.pushCleanup(`${item.form}/${role} 原始回执归档失败（必需件——原件保留 ${item.reports[role]}）：${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }
}

/** --dry-plan（IMPL-SPEC §3.2）：打印两形态目录布局、canonical argv、env 键清单与
 *  预检结果；不 spawn、不建 C:\（路径一律计划字符串）；退出 0。 */
function printDryPlan(runIdFlag) {
  const runId = runIdFlag ?? mkRunId()
  const privateRoot = winPath.join(PRIVATE_ROOT_BASE, runId)
  const lines = [
    '== W4A Windows 首探针 --dry-plan（计划面：不 spawn、不建 C:\\、零 fs 写）==',
    `runId: ${runId}${runIdFlag ? '' : '（自动生成，--run-id= 可指定；约定形态 w4a-<yyyymmdd>-<8hex>）'}`,
    `privateRoot（计划字符串）: ${privateRoot}`,
    '-- 预检结果（实跑门；Linux dry 不阻断）--'
  ]
  lines.push(`  platform=${process.platform}（实跑要求 win32——IMPL-SPEC §2.2）`)
  try {
    const pkg = JSON.parse(readFileSync(hostJoin(CHECKOUT, 'package.json'), 'utf-8'))
    lines.push(`  checkout package.json: name=${JSON.stringify(pkg.name)} main=${JSON.stringify(pkg.main)}`)
  } catch (e) {
    lines.push(`  checkout package.json 不可读：${e instanceof Error ? e.message : String(e)}`)
  }
  lines.push(`  checkout ${EXECUTED_ENTRY}: ${existsSync(hostJoin(CHECKOUT, EXECUTED_ENTRY)) ? '存在' : '缺失（实跑前 npm run build——workflow 已含该步）'}`)
  lines.push(`  夹具源 w4a-probe/fixture-entry.mjs（ESM 源——产物包 type:module）: ${existsSync(FIXTURE_SRC) ? '存在' : '缺失'}`)
  lines.push('  electron exe: 实跑时经 createRequire(\'electron/index.js\') 解析（与 PW 1.62 不传 executablePath 同源；须 electron.exe 结尾且存在）')
  lines.push(`  副本 node_modules 排除面: ${EXCLUDED_MODULES.map((m) => `node_modules/${m}`).join(', ')}（IMPL-SPEC §2.3.2）`)
  const sampleAttempts = Object.fromEntries(ROLES.map((r) => [r, `${ROLE_TAG[r]}-${mkHex()}`]))
  for (const form of FORMS) {
    const plan = planFormPaths(privateRoot, form)
    lines.push(`-- ${form} 栏目录布局（计划字符串）--`)
    for (const [k, v] of [['探针副本根', plan.col], ['receipts', plan.receipts], ['profiles.a', plan.profiles.a], ['profiles.b', plan.profiles.b], ['env-a', plan.env.a], ['env-b', plan.env.b],
      ...ROLES.map((r) => [`business/${ROLE_TAG[r]}`, plan.business[r]]), ...ROLES.map((r) => [`tmp/${ROLE_TAG[r]}`, plan.tmp[r]]),
      ...ROLES.map((r) => [`report/${ROLE_TAG[r]}`, plan.report[r]]), ['productMain(旁路)', plan.productMainAbs]]) lines.push(`  ${k}: ${v}`)
    lines.push(`-- ${form} 栏 canonical argv（样本 attemptId）--`)
    for (const role of ROLES) lines.push(`  ${role}: ${JSON.stringify(canonicalArgv(form, plan.profiles[ROLE_PROFILE[role]], sampleAttempts[role]))}`)
  }
  lines.push('-- 实例 env 键清单（八份同构、仅值不同；IMPL-SPEC §2.4）--')
  lines.push(`  ${INSTANCE_ENV_KEYS.join(', ')}`)
  lines.push('  值映射：SYNAPSE_USER_DATA=本实例 businessDir；TEMP/TMP=tmpDir；APPDATA/LOCALAPPDATA=env-a|env-b；其余按角色下发')
  console.log(lines.join('\n'))
  return 0
}

async function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--dry-plan')) return printDryPlan(argv.find((a) => a.startsWith('--run-id='))?.slice('--run-id='.length))
  const runIdFlag = argv.find((a) => a.startsWith('--run-id='))?.slice('--run-id='.length)
  const runId = runIdFlag ?? mkRunId()
  const privateRoot = winPath.join(PRIVATE_ROOT_BASE, runId)
  // [返工 R2-2] 回执文件名只用通过 RUN_ID_RE 的 runId：被拒输入不得进入文件名
  //（hostJoin 归一可把失败回执写出 w4a-out，如 `x\..\..\..\outside`→`C:\outside.json`）；
  // 原始输入仅作为 JSON 字符串保留在回执体内
  const runIdValid = RUN_ID_RE.test(runId)
  const receiptId = runIdValid ? `live-${runId}` : 'live-rejected-invalid-runid'
  // 统一错误收集器（返工缺陷 4）：recordBody/pushCleanup 共享递增 seq；此前 runForm
  // finally 写入 sink.cleanup 的收尾失败从未并入回执且无 seq——违反首败保全契约
  // （SPEC §6/复判阻断 1），本改造闭合
  const sink = {
    body: [], cleanup: [], collected: [], seq: 0,
    recordBody(message) { sink.body.push({ message, source: 'body', seq: ++sink.seq }) },
    pushCleanup(message) { sink.cleanup.push({ message, source: 'cleanup', seq: ++sink.seq }) }
  }
  const receipt = {
    schema: 'synapse-w4a-receipt/1',
    receiptId,
    runId,
    platform: 'win32',
    createdAt: new Date().toISOString(),
    errors: { firstBodyError: null, cleanupErrors: [] },
    runs: []
  }
  try {
    // [返工缺陷 5/R2-2] 实跑模式 runId 严格匹配约定形态（防 win32.join 逃逸私有根，
    // 如 ..\outside→C:\outside）——零启动，先于任何 mkdir/copy/spawn；--dry-plan 只打印不阻断
    if (!runIdValid) failBody(`runId 不符合约定形态 w4a-<yyyymmdd>-<8hex>：${JSON.stringify(runId)}（实跑拒绝——防私有根越界）`)
    const electronExe = assertRealPreflight()
    mkdirSync(privateRoot, { recursive: true })
    for (const form of FORMS) {
      // runForm 失败返回 null 并已在其 catch（先于 finally 收尾）recordBody 取 seq，
      // 此处不重复记录
      const run = await runForm(form, { runId, privateRoot, electronExe }, sink)
      if (run !== null) receipt.runs.push(run)
    }
  } catch (e) {
    sink.recordBody(e instanceof Error ? e.message : String(e))
    console.error('[w4a] 驱动失败（零启动）', e)
  }
  // 首败保全组装（IMPL-SPEC §2.6）：firstBodyError 恒居首；后续用例体错误与收尾失败
  // 按 seq 追加进 cleanupErrors（schema 无第三桶，判负口径一致；seq 全程严格递增且全大于首败）
  archiveArtifacts(sink)
  receipt.errors.firstBodyError = sink.body[0] ?? null
  receipt.errors.cleanupErrors = [...sink.body.slice(1), ...sink.cleanup].sort((a, b) => a.seq - b.seq)
  // [返工 R2-2] 写盘前词法归属断言（belt：receiptId 已结构性安全，仍核目标在 OUT_DIR 内）
  let receiptTarget = null
  try {
    receiptTarget = outPathInArchive(`receipt-${receipt.receiptId}.json`)
    writeFileSync(receiptTarget, `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600 })
  } catch (e) {
    console.error('[w4a] 联合回执写盘失败（无法上传）', e)
    return 1
  }
  const failed = receipt.errors.firstBodyError !== null || receipt.errors.cleanupErrors.length > 0
  console.log(`[w4a] 回执已写：${receiptTarget}（runs=${receipt.runs.length}，firstBodyError=${receipt.errors.firstBodyError === null ? 'null' : '有'}，cleanup=${receipt.errors.cleanupErrors.length}）；C:\\w4a-runs 原件记名保留不删（IMPL-SPEC §2.6）`)
  return failed ? 1 : 0
}

main().then((code) => { process.exitCode = code }).catch((e) => {
  console.error('[w4a] 驱动未捕获失败', e)
  process.exitCode = 1
})
