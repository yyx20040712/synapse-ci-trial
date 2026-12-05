/**
 * [④A W4A] Windows 单实例锁首探针·固定观测入口（ESM 源）。装进探针副本
 * out/main/index.js 位置（该档原构建真实 main 字节保存在旁路 out/main/index.product.js
 * ——IMPL-SPEC §2.3）；驱动＝w4a-probe/driver.mjs；判读契约＝仓外
 * ~/synapse-archive/scripts-audits/20261205-w4a-prep/judge-receipts.mjs（schema
 * synapse-w4a-receipt/1）。蓝本＝W 树 tests/fixtures/electron/profile-lock-probe/entry.cjs
 * （该蓝本以 __dirname 上溯定位同树产物，与本件按 env 收受 MAIN_PATH 不同）；改造点＝
 * IMPL-SPEC §2.7＋返工缺陷 1/2：
 * ① env 名换 SYNAPSE_W4A_*；MAIN_PATH 只接受 SYNAPSE_W4A_PRODUCT_MAIN，载入前
 *   sha256 须＝SYNAPSE_W4A_ORIGINAL_SHA256，不符＝前置失败非零退出绝不进锁路径；
 * ② boot 即原样记录 processArgv=process.argv（不剥离任何字段——过渡轮要原样记录
 *   Windows 实际映射，SPEC §5「判读不做跨形态深比较、不为对账剥离任何字段」）；
 * ③ businessDirSeen＝importedMain 后延迟采样（before-quit 时＋process 'exit' 同步
 *   终写各采一次，终值为最后一次）；NEG 未载产品恒 null（本机 Electron 44 Linux
 *   实测：app.exit(0) 触发 process 'exit' 且不发 before-quit；app.quit() 触发
 *   before-quit——仓外 probes/exit-probe 2026-12-05 记录）；
 * ④ 保留蓝本：产品加载前 userData 校验（不符 exit 2 不装委托）、描述符核对＋委托
 *   恰一次 Reflect.apply、CJS/ESM 双侧同见、请求处身份复核、windowsCreated 计数、
 *   second-instance 次数＋完整 argv 原样记录、before-quit→productQuitObserved、
 *   原子写 0600；
 * ⑤ win32 身份快照＝realpathSync.native＋lstat 拒符号链接（junction 同拒——libuv
 *   对 junction 按 symlink 上报，Node fs.lstatSync 同口径）；
 * ⑥ [返工缺陷 2] 委托返回 false（锁拒绝路径）时同步设
 *   exitReason='single-instance-lock-false'（judge-receipts.mjs:283 判据；true 保持
 *   null——A/B 正常保持运行无退出原因）。
 * 回执多记（供驱动拼装 run 级 role 字段，receipt-schema.md role 级表）：pid、
 * userDataSeen、userDataAtCall、identityMatched、
 * lockObserved.{called,result,matchedExpected,delegatedOriginal}、stage、exitReason。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { resolve as pathResolve, sep as pathSep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { app } from 'electron'

// env 名（SPEC.md §5 父进程下发清单；驱动侧 instanceEnv 同名单——IMPL-SPEC §2.4）
const REPORT = process.env.SYNAPSE_W4A_REPORT
const EXPECTED = process.env.SYNAPSE_W4A_EXPECTED_USER_DATA
const PRIVATE_ROOT = process.env.SYNAPSE_W4A_PRIVATE_ROOT
// [IMPL-SPEC §2.7.1] 不从其他通道接受 main 路径：只加载父进程下发的副本旁路 main
const MAIN_PATH = process.env.SYNAPSE_W4A_PRODUCT_MAIN
const ORIGINAL_SHA256 = process.env.SYNAPSE_W4A_ORIGINAL_SHA256
// electron 主进程模块须在求值期同步取得（boot 即装监听/校验，先于 ready；动态
// import 异步不可替代）——createRequire 仅用于 require('electron') 一处
const require = createRequire(import.meta.url)

function sha256File(p) {
  return createHash('sha256').update(readFileSync(p)).digest('hex')
}

/** [IMPL-SPEC §2.7.5] 物理身份快照：lstat 拒符号链接（junction 同拒），
 *  realpathSync.native 取真实落点；不适格一律 null（不猜）。 */
function identitySnapshot(p) {
  let st
  try {
    st = lstatSync(p)
  } catch {
    return null
  }
  if (st.isSymbolicLink()) return null // 链接/junction 不作身份
  if (!st.isDirectory()) return null
  try {
    return { real: realpathSync.native(p) }
  } catch {
    return null
  }
}

function identityMatchesSnapshot(p, snap) {
  const cur = identitySnapshot(p)
  if (cur === null || snap === null) return false
  return cur.real === snap.real
}

const report = {
  schema: 'synapse-w4a-probe-instance/1',
  runId: process.env.SYNAPSE_W4A_RUN_ID ?? null,
  role: process.env.SYNAPSE_W4A_ROLE ?? null,
  attemptId: process.env.SYNAPSE_W4A_ATTEMPT_ID ?? null,
  pid: process.pid,
  // [IMPL-SPEC §2.7.2] boot 即原样记录 process.argv（loader 剥离已发生在这之前；
  // 夹具不再做任何剥离）
  processArgv: process.argv.slice(),
  appPath: app.getAppPath(),
  appName: app.getName(),
  isPackaged: app.isPackaged,
  expectedUserData: EXPECTED ?? null,
  userDataSeen: null,
  userDataAtCall: null,
  identityMatched: null,
  businessDirSeen: null,
  tmpDirSeen: os.tmpdir(),
  lockObserved: { called: 0, result: null, matchedExpected: null, delegatedOriginal: false },
  windowsCreated: 0,
  secondInstanceCount: 0,
  secondInstanceArgv: null,
  productQuitObserved: false,
  importedMain: false,
  loadedMain: null,
  stage: 'boot',
  exitReason: null
}

function writeReport() {
  if (!REPORT) return
  try {
    // 原子写 0600（蓝本纪律：tmp+rename；写失败保留 stderr 诊断不吞）
    const tmp = `${REPORT}.tmp-${process.pid}`
    writeFileSync(tmp, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
    renameSync(tmp, REPORT)
  } catch (err) {
    console.error('[w4a-probe] 回执写入失败', err)
  }
}

// [二跑实证补遗] boot 帧立即落盘：main 求值起点的最早写盘证据（区分「main 引导晚」
// 与「写路径中途失败」——Windows Electron stderr 被吞，只能靠文件时间线判别）
writeReport()

app.on('browser-window-created', () => {
  report.windowsCreated += 1
  writeReport()
})

app.on('second-instance', (_event, argv) => {
  report.secondInstanceCount += 1
  // 完整 argv 原样记录（过渡轮：三份 argv 的 Windows 实际映射载体之一）
  report.secondInstanceArgv = Array.isArray(argv) ? argv.map(String) : null
  report.stage = 'second-instance-received'
  writeReport()
})

app.on('before-quit', () => {
  report.productQuitObserved = true
  sampleBusinessDir()
  writeReport()
})

// [IMPL-SPEC §2.7.3] businessDirSeen＝importedMain 后延迟采样；未载产品（NEG）
// 恒 null——guard 而非采样后回退，避免声称未发生的 bootstrap 覆盖（复判阻断口径）
function sampleBusinessDir() {
  if (report.importedMain !== true) return
  report.businessDirSeen = app.getPath('userData')
}

// 进程退出同步终写（'exit' 监听只许同步操作；writeFileSync/renameSync 均同步）。
// 实测 app.exit(0) 也触发本事件（仓外 probes/exit-probe P2）——A/B 收尾
// （app.exit，不发 before-quit）的 businessDirSeen 终值由此保证。
process.on('exit', () => {
  sampleBusinessDir()
  writeReport()
})

const actual = app.getPath('userData')
report.userDataSeen = actual
console.error('[w4a-probe] stage=boot', JSON.stringify({
  actual, expected: EXPECTED, root: PRIVATE_ROOT ?? null, main: MAIN_PATH ?? null
}))

// ── ① 旁路 main 存在＋字节核对（IMPL-SPEC §2.7.1：不符＝前置失败非零退出，绝不进锁路径）
if (!MAIN_PATH || !existsSync(MAIN_PATH)) {
  report.stage = 'main-load-error'
  report.exitReason = 'product-main-missing'
  writeReport()
  console.error('[w4a-probe] 副本旁路 main 缺失', JSON.stringify({ main: MAIN_PATH }))
  app.exit(3)
}
if (!ORIGINAL_SHA256 || sha256File(MAIN_PATH) !== ORIGINAL_SHA256) {
  report.stage = 'main-load-error'
  report.exitReason = 'original-sha256-mismatch'
  writeReport()
  console.error('[w4a-probe] 旁路 main 哈希与该档原构建不符', JSON.stringify({
    main: MAIN_PATH, declared: ORIGINAL_SHA256 ?? null
  }))
  app.exit(3)
}

// ── ② 私有根与预期 userData 校验（保留蓝本逻辑：不符 exit 2，不装委托）
let identitySnap = null
if (!PRIVATE_ROOT || !pathResolve(PRIVATE_ROOT) || !EXPECTED) {
  report.stage = 'prelock-userdata-mismatch'
  report.exitReason = 'private-root-missing'
  writeReport()
  console.error('[w4a-probe] 私有根/预期 userData 未设置', JSON.stringify({ root: PRIVATE_ROOT }))
  app.exit(2)
} else if (!pathResolve(EXPECTED).startsWith(pathResolve(PRIVATE_ROOT) + pathSep)) {
  report.stage = 'prelock-userdata-mismatch'
  report.exitReason = 'outside-private-root'
  writeReport()
  console.error('[w4a-probe] 预期路径不在本轮私有根内', JSON.stringify({ expected: EXPECTED, root: PRIVATE_ROOT }))
  app.exit(2)
} else {
  identitySnap = identitySnapshot(EXPECTED)
  if (identitySnap === null) {
    report.stage = 'prelock-userdata-mismatch'
    report.exitReason = 'expected-not-real-directory'
    writeReport()
    console.error('[w4a-probe] 预期路径不是真实目录（或经链接/junction）', JSON.stringify({ expected: EXPECTED }))
    app.exit(2)
  }
}

// ── ③ 预期/实际一致（不符＝绝不装委托、绝不进锁路径；NEG 用例落此处：
//    实际参数仍为 a、声明预期 b——SPEC §5「不得把实际和预期一起改成 b」）
if (report.stage === 'boot' && (!EXPECTED || EXPECTED !== actual)) {
  report.stage = 'prelock-userdata-mismatch'
  report.exitReason = 'prelock-userdata-mismatch'
  writeReport()
  console.error('[w4a-probe] userData 不符，产品加载前退出', JSON.stringify({ actual, expected: EXPECTED }))
  app.exit(2)
} else {
  // ── ④ 描述符身份核对＋观测委托（恰一次 Reflect.apply；请求处身份复核）
  let descriptor
  let probe = app
  while (probe !== null && descriptor === undefined) {
    descriptor = Object.getOwnPropertyDescriptor(probe, 'requestSingleInstanceLock')
    if (descriptor === undefined) probe = Object.getPrototypeOf(probe)
  }
  const installable =
    descriptor !== undefined && descriptor.configurable === true &&
    (descriptor.writable === true || descriptor.set !== undefined) && Object.isExtensible(app)
  if (!installable) {
    report.stage = 'observer-unavailable'
    report.exitReason = 'observer-unavailable'
    writeReport()
    console.error('[w4a-probe] 锁方法不可观测（descriptor 不满足）', JSON.stringify({
      hasDescriptor: descriptor !== undefined,
      configurable: descriptor ? descriptor.configurable : null,
      writable: descriptor ? descriptor.writable ?? null : null,
      extensible: Object.isExtensible(app)
    }))
    app.exit(4) // 专用非零：观测不可用（区别于锁前 mismatch 的 2）
  } else {
    console.error('[w4a-probe] stage=boot 描述符核对通过，安装委托')
    const original = app.requestSingleInstanceLock
    /** 锁观测委托：恰一次 Reflect.apply 原函数并原样返回实际布尔；先落调用帧再委托；
     *  请求处 userData/身份不符则不委托（真实锁请求未发生）。 */
    const observer = function observedRequestSingleInstanceLock(...args) {
      report.lockObserved.called += 1
      const userDataAtCall = app.getPath('userData')
      const matched = EXPECTED !== null && userDataAtCall === EXPECTED
      report.userDataAtCall = userDataAtCall
      report.lockObserved.matchedExpected = matched
      const identityOk = identitySnap !== null && identityMatchesSnapshot(userDataAtCall, identitySnap)
      report.identityMatched = identityOk
      if (!matched || !identityOk) {
        report.stage = 'prelock-userdata-mismatch-at-request'
        report.exitReason = identityOk ? 'prelock-userdata-mismatch' : 'identity-changed-at-request'
        writeReport()
        console.error('[w4a-probe] 请求处 userData 不符，不委托真实锁', JSON.stringify({ userDataAtCall, expected: EXPECTED }))
        app.exit(2)
        return undefined // app.exit 同步终止后不可达；显式返回满足签名
      }
      writeReport() // 先发布调用帧
      let result
      try {
        result = Reflect.apply(original, app, args) // 恰一次委托真实锁
      } catch (err) {
        report.stage = 'lock-delegate-error'
        report.exitReason = `lock-delegate-error:${err instanceof Error ? err.message : String(err)}`
        writeReport()
        throw err // 原异常单列原样抛（delegatedOriginal 保持 false）
      }
      report.lockObserved.delegatedOriginal = true
      report.lockObserved.result = result
      // [返工缺陷 2] 锁拒绝路径的 exitReason 在委托处同步落定（judge:283 判据）：
      // A′ 走产品 quit（before-quit 不改 exitReason）；true 保持 null（A/B 保持运行）
      if (result === false) report.exitReason = 'single-instance-lock-false'
      report.stage = 'lock-observed'
      writeReport()
      return result
    }
    Object.defineProperty(app, 'requestSingleInstanceLock', {
      value: observer, configurable: true, writable: true
    })
    // ── ⑤ CJS/ESM 双侧同见同一委托才继续（蓝本纪律；本件为 ESM，require 侧经 createRequire）
    try {
      assert.equal(require('electron').app.requestSingleInstanceLock, observer)
    } catch (err) {
      report.stage = 'observer-unavailable'
      report.exitReason = `cjs-identity:${err instanceof Error ? err.message : String(err)}`
      writeReport()
      console.error('[w4a-probe] CJS 侧委托身份不符', err)
      app.exit(4)
    }
    import('electron')
      .then((esm) => {
        try {
          assert.equal(esm.app.requestSingleInstanceLock, observer)
        } catch (err) {
          report.stage = 'observer-unavailable'
          report.exitReason = `esm-identity:${err instanceof Error ? err.message : String(err)}`
          writeReport()
          console.error('[w4a-probe] ESM 侧委托身份不符', err)
          app.exit(4)
          return undefined
        }
        // ── ⑥ 动态 import 旁路 main（该档原构建真实 main，ESM）；sha256 已在 boot 核对
        report.stage = 'delegating-to-product'
        writeReport()
        import(pathToFileURL(MAIN_PATH).href)
          .then(() => {
            report.importedMain = true
            report.loadedMain = {
              path: MAIN_PATH,
              sha256: ORIGINAL_SHA256,
              matchesOriginalArchiveBuild: true
            }
            // [返工 R2-1] 锁假路径（A′）补采样：产品在动态 import 完成前已调 quit，
            // before-quit 时 importedMain 仍 false、guard 跳过采样，且产品 quit 的原生
            // 退出不触发 Node process 'exit' 钩子（冒烟 probe-b.json 红证）——此处
            // importedMain=true 后立即补采（锁假分支不进 bootstrap，userData 仍＝受控
            // 目录 a）。锁 true 路径保持退出时采样不变（import 完成时 bootstrap 尚未
            // 运行，提前采样会记到覆盖前落点）
            if (report.lockObserved.result === false) sampleBusinessDir()
            report.stage = 'main-loaded'
            writeReport()
          })
          .catch((loadErr) => {
            report.stage = 'main-load-error'
            report.exitReason = `main-load-error:${loadErr instanceof Error ? loadErr.message : String(loadErr)}`
            writeReport()
            console.error('[w4a-probe] 真实主进程加载失败', loadErr)
            app.exit(3)
          })
        return undefined
      })
      .catch((err) => {
        report.stage = 'observer-unavailable'
        report.exitReason = `esm-import:${err instanceof Error ? err.message : String(err)}`
        writeReport()
        console.error('[w4a-probe] ESM import electron 失败', err)
        app.exit(4)
      })
  }
}
