/**
 * 类型垫片（scripts/run-history-e2e.mjs 同目录——e2e-launch-log 同型）。
 * plain ESM 件的 TS 消费面声明；运行时行为以 .mjs 件头注为准。
 * [F-TESTSYS-01 ④C] 供 tests/unit/tools/history-e2e-runner.test.ts 消费装配面
 * （cellEvidenceRequest/makeCellEvidenceCollector/EVIDENCE_STAGING_ENV）；
 * CLI 语义不在此声明（无默认导出、直接执行才运行）。
 */
import type { HistoryE2ECellEvidenceContext, HistoryE2ECellPlan } from '../tests/utils/history-e2e-runner-core.mjs'

/** 显式 CI 暂存上下文开关：指向调用方按作业排他预建的暂存根即装配逐格取件 */
export const EVIDENCE_STAGING_ENV: string

/** 格→取件参数映射结果（scripts/ci-e2e-evidence.mjs collectRoundEvidence 入参） */
export interface CellEvidenceRequest {
  repoRoot: string
  stagingRoot: string
  /** publish 路径段：history-<组>-<档>（SAFE_NAME_RE 安全字符集） */
  slot: string
  /** 父层预置 stamp：<UUID>-<组>-<档>（runner-core PW_RUN_STAMP 同源） */
  expectedStamp: string
  expectedPlatform: string
  /** T2 round-start label：history-<组>-<档> */
  expectedLabel: string
  /** 只从格内读父摘要（格目录内 round-summary-latest.json；绝不指向仓根共享 latest） */
  summaryPath: string
  /** 本格 T2 轮目录 */
  roundDir: string
  /** 目的目录轮号=本格 T2 轮号（lr-…） */
  roundNo: string
}

/** 取件回执形状（EvidenceResult 的消费子面；完整声明见 ci-e2e-evidence.d.mts） */
export interface CellEvidenceCollectResult {
  status?: string
  publishable?: boolean
  publishedFiles?: string[]
  reasons?: string[]
}

export function cellEvidenceRequest(
  ctx: HistoryE2ECellEvidenceContext & { repoRoot: string; stagingRoot: string; platform: string }
): CellEvidenceRequest

export function makeCellEvidenceCollector(options: {
  repoRoot: string
  stagingRoot: string
  platform: string
  /** 默认=scripts/ci-e2e-evidence.mjs collectRoundEvidence */
  collect?: (request: CellEvidenceRequest) => CellEvidenceCollectResult
  /** 默认=node fs 直写（先递归建目录）；测试注入假面 */
  writeReceipt?: (path: string, content: string) => void
}): (ctx: HistoryE2ECellEvidenceContext) => CellEvidenceCollectResult

/** 未启动格记账（写 `<暂存根>/results/<格槽>-not-run.json`；executed 中的格跳过） */
export function recordNotRunCells(options: {
  stagingRoot: string
  planned: HistoryE2ECellPlan[]
  executed?: Array<{ cell: string }> | null
  reason?: string
}): void
