/**
 * 类型垫片（tests/utils/history-e2e-runner-core.mjs 同目录——e2e-launch-log
 * 同型）。plain ESM 件的 TS 消费面声明；运行时行为以 .mjs 件头注为准。
 */

export interface HistoryE2ECellPlan {
  cell: string
  group: string
  phase: 'isolation' | 'regular'
  specFiles: string[]
}

export interface HistoryE2ECellOutcome {
  cell: string
  ok: boolean
  titles: { run: string[]; skip: string[] } | null
  evidenceDir: string | null
}

export interface HistoryE2ERunResult {
  ok: boolean
  code: number
  runId?: string
  buildRoot: string
  buildDirs?: Record<string, string>
  evidenceBase?: string
  cell?: string
  group?: string
  phase?: string
  childStatus?: number | null
  reasons?: string[]
  /** [④C §4.4] 逐格取件回调异常（单列——不参与退出码与判据） */
  evidenceErrors?: string[]
  failingTitles?: string[]
  titles?: { run: string[]; skip: string[] }
  evidenceDir?: string
  pwJsonPath?: string
  attemptsPath?: string
  results?: HistoryE2ECellOutcome[]
}

/** [④C §4.4] 逐格取件回调收到的父层已知身份（不含判读结果） */
export interface HistoryE2ECellEvidenceContext {
  cell: string
  runId: string
  group: string
  phase: string
  /** 本格 T2 轮号（lr-…；与父层 UUID runId 不同源） */
  t2RunId: string
  /** 本格 T2 轮目录（beginLaunchRound 的 round.dir） */
  roundDir: string
  /** 格证据目录（test-results/history-e2e/<runId>/<组档>） */
  evidenceDir: string
  /** 本格 PW 输出叶目录 */
  leafAbs: string
  childStatus: number | null
}

export interface HistoryE2ERunnerDeps {
  fs?: {
    mkdirSync(path: string, opts?: { recursive?: boolean }): void
    existsSync(path: string): boolean
    writeFileSync(path: string, data: string): void
    readFileSync(path: string, encoding: string): string
  }
  spawnSync(
    cmd: string,
    args: string[],
    opts: { cwd?: string; env?: Record<string, string | undefined>; stdio?: string }
  ): { status: number | null; signal: string | null }
  roundFactory(opts: { label: string; rootDir: string }): {
    runId(): string
    dir: string
    attemptsPath: string
    endRound(status: string, extra?: unknown): unknown
  }
  makeRunId?(): string
  summarizeRound?(dir: string, expectedRunId?: string | null): unknown
  scanLedger?(attemptsPath: string, expectedRunId?: string | null): unknown
  /** 格摘要落盘缝（默认=node fs 直写；测试注入假面） */
  writeRoundSummaryFileSync?(path: string, summary: unknown): void
  /** [④C §4.4] 逐格取件回调缝（可选；正常本地不传——生产入口仅显式 CI 暂存
   *  上下文装配。调用点=endRound→collectParentRoundSummary 之后、子码早退/
   *  judge 与下一次 spawn 之前；抛错被 runner 捕获进 evidenceErrors 单列） */
  onCellEvidence?(ctx: HistoryE2ECellEvidenceContext): void
}

export function planCells(groupArg: string, specs?: unknown[]): HistoryE2ECellPlan[]

export function runHistoryE2E(options: {
  groupArg: string
  repoRoot: string
  env?: Record<string, string | undefined>
  platform?: string
  deps?: HistoryE2ERunnerDeps
}): Promise<HistoryE2ERunResult>
