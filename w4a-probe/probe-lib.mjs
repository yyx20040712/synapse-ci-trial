/**
 * w4a-probe/probe-lib.mjs —— ④A Windows 首探针共用件（IMPL-SPEC §0.3：回执轮询、
 * 直启 spawn＋退出证据、sha256、词法边界/规范化键）。
 *
 * 判读契约＝仓外 ~/synapse-archive/scripts-audits/20261205-w4a-prep/judge-receipts.mjs；
 * 退出证据四态语义沿 W 树 tests/diagnostics/profile-lock-exit-evidence.ts
 * （ensureRealExit：信号发送后仍等真实 exit 事件；不以 proc.killed 当退出；
 * 超时杀记 killed-on-timeout，绝不冒充 exit-proven——IMPL-SPEC §2.6）。
 * 轮询语义沿 W 树 tests/diagnostics/profile-lock-probe-lib.ts（pollReport）。
 * 路径词法面与判读件同口径：path.win32（拒 `..`、相对形态、跨盘、同名前缀兄弟；
 * 互异按规范化键＝win32.resolve＋小写——复判阻断 2）。
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
// [三跑根因修正] 只用同步读：fs.readFile 是回调版（await + 'utf-8' 会把字符串当
// 回调抛 ERR_INVALID_ARG_TYPE——三跑心跳实证每 tick 皆抛、前两跑被 catch 吞成
// null），promise 版在 node:fs/promises；轮询面 250ms 一 tick，同步读足够且免混用
import { readFileSync, lstatSync, realpathSync, readdirSync, statSync } from 'node:fs'
import { dirname, win32 as winPath } from 'node:path'

/** 文件 sha256（副本构建/夹具校验共用；bundle 量级一次读入即可）。 */
export function sha256File(p) {
  return createHash('sha256').update(readFileSync(p)).digest('hex')
}

/** 读一份夹具回执 JSON；不存在/未落盘/未写完（原子写保证不会半帧）→ null。 */
export async function readReport(p) {
  try {
    return JSON.parse(readFileSync(p, 'utf-8'))
  } catch {
    return null
  }
}

const sleep = (ms) => new Promise((res) => setTimeout(res, ms))

/**
 * 回执轮询（蓝本 pollReport 语义）：谓词满足→终读复核后返回；超时→抛错
 * （终帧随错误保留，不吞）。夹具回执为原子写，读到即整帧。
 * [二跑实证补遗] Windows Electron 的 stderr 被吞（夹具诊断不可见）且轮询期
 * readFile 连续失败而目录清单见文件——本件携带判别性仪器：每 tick 记 exists/
 * size/mtime/读错误（readReport 把错误吞成 null，此处单独捕获原错误码），
 * 每 5s 心跳打 driver stderr（workflow 日志可见），超时附完整诊断摘要。
 */
export async function pollReport(p, pred, { label, timeoutMs = 30_000, intervalMs = 250 } = {}) {
  const startedAt = Date.now()
  const deadline = startedAt + timeoutMs
  let firstExistsAt = null, firstReadOkAt = null, lastErr = null, lastSize = -1, lastMtime = null, lastBeat = 0
  for (;;) {
    let r = null
    try {
      const st = statSync(p)
      if (firstExistsAt === null) firstExistsAt = Date.now() - startedAt
      lastSize = st.size
      lastMtime = st.mtimeMs
    } catch (e) {
      lastErr = `stat:${e instanceof Error ? (e.code ?? e.message) : String(e)}`
    }
    try {
      r = JSON.parse(readFileSync(p, 'utf-8'))
      if (firstReadOkAt === null) firstReadOkAt = Date.now() - startedAt
      lastErr = null
    } catch (e) {
      lastErr = `read/parse:${e instanceof Error ? (e.code ?? e.message) : String(e)}`
    }
    if (r !== null && pred(r)) {
      const final = await readReport(p)
      if (final !== null && pred(final)) return final
    }
    const now = Date.now()
    if (now - lastBeat >= 5_000) {
      lastBeat = now
      console.error(`[poll-heartbeat] ${label} t=${now - startedAt}ms exists=${firstExistsAt !== null}@${firstExistsAt ?? '-'}ms readOk=${firstReadOkAt !== null}@${firstReadOkAt ?? '-'}ms size=${lastSize} mtime=${lastMtime ?? '-'} lastErr=${lastErr ?? '无'}`)
    }
    if (now > deadline) {
      let listing = '(不可读)'
      try {
        listing = readdirSync(dirname(p)).join(', ') || '(空目录)'
      } catch { /* 保留默认 */ }
      throw new Error(`回执轮询超时（${timeoutMs}ms）：${label}——终帧=${JSON.stringify(r)}；诊断={existsAt:${firstExistsAt ?? 'null'}ms,readOkAt:${firstReadOkAt ?? 'null'}ms,size:${lastSize},mtime:${lastMtime ?? 'null'},lastErr:${lastErr ?? 'null'}}；回执目录=${listing}`)
    }
    await sleep(intervalMs)
  }
}

/**
 * 词法边界归属（judge-receipts.mjs lexicallyWithin 同实现）：拒 `..` 上跳、
 * 相对形态（relative 结果为绝对＝跨盘）、同名前缀兄弟目录被归一成 `..\…`。
 * 只做词法判定；链接/junction 身份由驱动 realpath 实测（回执 rootIdentity）。
 */
export function lexicallyWithin(root, p) {
  if (typeof root !== 'string' || root.length === 0 || !winPath.isAbsolute(root)) return false
  if (typeof p !== 'string' || p.length === 0 || !winPath.isAbsolute(p)) return false
  const rel = winPath.relative(root, p)
  if (rel === '') return true // 恰为根本身
  return rel !== '..' && !rel.startsWith(`..${winPath.sep}`) && !winPath.isAbsolute(rel)
}

/** 规范化键（Windows 默认大小写不敏感卷语义；judge normKey 同口径）。 */
export function normKey(p) {
  if (typeof p !== 'string' || p.length === 0) return null
  try {
    return winPath.resolve(p).toLowerCase()
  } catch {
    return p.toLowerCase()
  }
}

/** win32 身份快照：lstat 拒符号链接（junction 同拒）＋realpathSync.native。 */
export function winIdentitySnapshot(p) {
  let st
  try {
    st = lstatSync(p)
  } catch {
    return null
  }
  if (st.isSymbolicLink()) return null
  if (!st.isDirectory()) return null
  try {
    return { real: realpathSync.native(p) }
  } catch {
    return null
  }
}

/**
 * 直启（NEG/A′；IMPL-SPEC §2.1）：spawn(ELECTRON_BIN, canonicalArgv) 不经 shell；
 * 自 spawn 起持有句柄（child 由调用方保存），exited 按退出四态语义交付：
 * - 正常退出（未发终止信号）→ { code, signal, killedByTimeout: false }；
 * - 超时→仅对本已知实例发终止信号→仍等真实 exit 事件→
 *   { code, signal, killedByTimeout: true }（state 由驱动记 killed-on-timeout，
 *   绝不冒充 exit-proven——IMPL-SPEC §2.6）；
 * - 终止信号发送失败/杀后仍无真实退出事件/spawn error → reject（缺证，不视为结束）。
 */
export function spawnDirect({ executable, argv, cwd, env, timeoutMs = 30_000 }) {
  const child = spawn(executable, argv, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const exited = new Promise((resolve, reject) => {
    let killInitiated = false
    const timer = setTimeout(() => {
      if (child.exitCode !== null || child.signalCode !== null) return
      killInitiated = true
      try {
        child.kill()
      } catch (e) {
        reject(new Error(`终止信号发送失败（不视为结束） pid=${child.pid}：${e instanceof Error ? e.message : String(e)}`))
        return
      }
      // 杀信号后仍等真实退出事件（IMPL-SPEC §2.6：真实退出事件仍须等到）
      const killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          reject(new Error(`终止信号后 10s 仍无真实退出事件（不视为结束） pid=${child.pid}`))
        }
      }, 10_000)
      child.once('exit', (code, signal) => {
        clearTimeout(killTimer)
        resolve({ code, signal, killedByTimeout: true })
      })
    }, timeoutMs)
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(new Error(`spawn 失败（不是「未得锁」）：${e instanceof Error ? e.message : String(e)}`))
    })
    child.on('exit', (code, signal) => {
      if (killInitiated) return // 超时路径已在上方 resolve
      clearTimeout(timer)
      resolve({ code, signal, killedByTimeout: false })
    })
  })
  return { child, exited }
}

/** 等一个本已知的直启子进程真实退出事件（有界；不以 proc.killed 当退出——
 *  W 树 profile-lock-exit-evidence.ts ensureRealExit 语义；仅对本轮自有句柄）。 */
export function childRealExit(child, timeoutMs = 10_000) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`终止信号后 ${timeoutMs}ms 仍无真实退出事件 pid=${child.pid}（不视为结束）`)), timeoutMs)
    child.once('exit', () => { clearTimeout(timer); resolve() })
  })
}

/**
 * PW 实例收尾（IMPL-SPEC §2.5.5；appRef 为 PW ElectronApplication，鸭子类型访问）：
 * app.exit(0) 发后即弃（响应可能随进程死亡丢失）＋对 app.process() 有界等真实
 * exit 事件（30s）。禁用 app.close()——PW 1.62 close 经 CDP 调产品 app.quit()
 * （coreBundle setCustomCloseHandler 已核），触发 before-quit 会把 A/B
 * productQuitObserved 变 true 违反 schema；app.exit 不发 before-quit。超时→仅对
 * 本已知实例发终止信号→仍等真实退出事件→记 killed-on-timeout（绝不冒充
 * exit-proven——IMPL-SPEC §2.6）。code/signal 的期望值核对由调用方按 §2.5 判。
 */
export async function closePWApp(appRef) {
  const proc = appRef.process()
  const exitEvent = new Promise((res) => {
    if (proc.exitCode !== null || proc.signalCode !== null) res({ code: proc.exitCode, signal: proc.signalCode })
    else proc.once('exit', (code, signal) => res({ code, signal }))
  })
  void appRef.evaluate(({ app: electronApp }) => { electronApp.exit(0) }).catch(() => {})
  let timedOut = false
  let timer = null
  const ev = await Promise.race([
    exitEvent,
    // [首跑实证补遗] 冷启动下 app.exit 会排队到 main 引导完成——30s 不够，放宽到 120s
    new Promise((res) => { timer = setTimeout(() => { timedOut = true; res(null) }, 120_000) })
  ])
  if (timer !== null) clearTimeout(timer)
  if (timedOut) {
    try { proc.kill() } catch { /* 已死则忽略 */ }
    const killed = await exitEvent
    return { code: killed.code, signal: killed.signal, state: 'killed-on-timeout', killedByTimeout: true }
  }
  return { code: ev.code, signal: ev.signal, state: 'exit-proven', killedByTimeout: false }
}
