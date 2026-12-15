import type { KpiEmployeeRow } from './types'

export interface KpiScoreBreakdown {
  rt_tk: number | null
  rt_bt: number | null
  cll30n: number | null
  clps7n: number | null
  clpn7n_tk: number | null
  total_dh: number | null
}

export interface KpiEmployeeScore {
  eligible: boolean
  workVolume: number
  totalScore: number | null
  maxScore: number
  rank: number | null
  eligibleCount: number
  breakdown: KpiScoreBreakdown
}

export interface KpiRankingResult {
  byAccount: Record<string, KpiEmployeeScore>
  eligibleCount: number
  maxScore: number
  top3: Array<{
    employee: KpiEmployeeRow
    score: KpiEmployeeScore
  }>
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function assignMetricPoints(
  eligibleRows: KpiEmployeeRow[],
  n: number,
  extractor: (row: KpiEmployeeRow) => number | null,
  direction: 'asc' | 'desc'
): Map<string, number | null> {
  const result = new Map<string, number | null>()
  const valid: Array<{ account: string; val: number }> = []

  for (const row of eligibleRows) {
    const v = extractor(row)
    if (isFiniteNumber(v)) {
      valid.push({ account: row.account, val: v })
    } else {
      result.set(row.account, null)
    }
  }

  valid.sort((a, b) => (direction === 'asc' ? a.val - b.val : b.val - a.val))

  // Standard competition ranking: đồng hạng nhận cùng điểm cao nhất của nhóm (N -> 1)
  let prevVal: number | null = null
  let prevRankIdx = 0
  for (let i = 0; i < valid.length; i++) {
    const item = valid[i]
    const rankIdx = prevVal !== null && item.val === prevVal ? prevRankIdx : i
    prevVal = item.val
    prevRankIdx = rankIdx
    const pts = Math.max(1, n - rankIdx)
    result.set(item.account, pts)
  }

  return result
}

/**
 * Tính điểm & xếp hạng KPIs Tổng Quan theo danh sách nhân sự đang lọc:
 * - Điều kiện xét: Total TK (KPI) + Bảo Trì + Swap >= 1 (nếu < 1 thì không xét).
 * - Với N nhân sự đủ điều kiện:
 *   1. RT-TK, RT-BT, CLL30N, PS7N BT, PS7N TK: càng nhỏ càng tốt (nhỏ nhất N điểm -> lớn nhất 1 điểm).
 *   2. TỔNG ĐH: càng cao càng tốt (cao nhất N điểm -> nhỏ nhất 1 điểm).
 *   3. Tổng điểm = tổng điểm 6 chỉ số (tối đa 6 * N điểm) -> xếp hạng #1..#N.
 */
export function computeKpiScoresAndRanks(employees: KpiEmployeeRow[]): KpiRankingResult {
  const byAccount: Record<string, KpiEmployeeScore> = {}
  const eligibleRows: KpiEmployeeRow[] = []

  for (const emp of employees) {
    const workVol =
      (Number(emp.tk_kpi_volume) || 0) +
      (Number(emp.bt_volume) || 0) +
      (Number(emp.tk_swap_volume) || 0)
    if (workVol >= 1) {
      eligibleRows.push(emp)
    } else {
      byAccount[emp.account] = {
        eligible: false,
        workVolume: workVol,
        totalScore: null,
        maxScore: 0,
        rank: null,
        eligibleCount: 0,
        breakdown: {
          rt_tk: null,
          rt_bt: null,
          cll30n: null,
          clps7n: null,
          clpn7n_tk: null,
          total_dh: null,
        },
      }
    }
  }

  const n = eligibleRows.length
  const maxScore = n * 6

  if (n === 0) {
    return { byAccount, eligibleCount: 0, maxScore: 0, top3: [] }
  }

  // Cập nhật eligibleCount / maxScore cho cả dòng không xét
  for (const key of Object.keys(byAccount)) {
    byAccount[key].eligibleCount = n
    byAccount[key].maxScore = maxScore
  }

  const ptsRtTk = assignMetricPoints(eligibleRows, n, (r) => r.rt_tk_hours, 'asc')
  const ptsRtBt = assignMetricPoints(eligibleRows, n, (r) => r.rt_bt_hours, 'asc')
  const ptsCll30n = assignMetricPoints(eligibleRows, n, (r) => r.cll30n_pct, 'asc')
  const ptsClps7n = assignMetricPoints(eligibleRows, n, (r) => r.clps7n_pct, 'asc')
  const ptsClpn7nTk = assignMetricPoints(eligibleRows, n, (r) => r.clpn7n_tk_pct, 'asc')
  const ptsTotalDh = assignMetricPoints(eligibleRows, n, (r) => r.total_dung_hen_pct, 'desc')

  const scoredList: Array<{ employee: KpiEmployeeRow; score: KpiEmployeeScore }> = []

  for (const emp of eligibleRows) {
    const workVol =
      (Number(emp.tk_kpi_volume) || 0) +
      (Number(emp.bt_volume) || 0) +
      (Number(emp.tk_swap_volume) || 0)
    const b: KpiScoreBreakdown = {
      rt_tk: ptsRtTk.get(emp.account) ?? null,
      rt_bt: ptsRtBt.get(emp.account) ?? null,
      cll30n: ptsCll30n.get(emp.account) ?? null,
      clps7n: ptsClps7n.get(emp.account) ?? null,
      clpn7n_tk: ptsClpn7nTk.get(emp.account) ?? null,
      total_dh: ptsTotalDh.get(emp.account) ?? null,
    }
    const total =
      (b.rt_tk ?? 0) +
      (b.rt_bt ?? 0) +
      (b.cll30n ?? 0) +
      (b.clps7n ?? 0) +
      (b.clpn7n_tk ?? 0) +
      (b.total_dh ?? 0)

    const scoreObj: KpiEmployeeScore = {
      eligible: true,
      workVolume: workVol,
      totalScore: total,
      maxScore,
      rank: null,
      eligibleCount: n,
      breakdown: b,
    }
    byAccount[emp.account] = scoreObj
    scoredList.push({ employee: emp, score: scoreObj })
  }

  // Sắp xếp theo tổng điểm giảm dần; tie-breaker: Tổng ĐH cao hơn -> KL cao hơn -> account
  scoredList.sort((a, b) => {
    const sa = a.score.totalScore ?? -1
    const sb = b.score.totalScore ?? -1
    if (sb !== sa) return sb - sa
    const dha = Number(a.employee.total_dung_hen_pct) || 0
    const dhb = Number(b.employee.total_dung_hen_pct) || 0
    if (dhb !== dha) return dhb - dha
    if (b.score.workVolume !== a.score.workVolume) return b.score.workVolume - a.score.workVolume
    return a.employee.account.localeCompare(b.employee.account, 'vi')
  })

  // Gán xếp hạng (đồng tổng điểm thì đồng hạng: 1, 1, 3...)
  let prevTotal: number | null = null
  let prevRank = 1
  for (let i = 0; i < scoredList.length; i++) {
    const curTotal = scoredList[i].score.totalScore ?? 0
    const rank = prevTotal !== null && curTotal === prevTotal ? prevRank : i + 1
    prevTotal = curTotal
    prevRank = rank
    scoredList[i].score.rank = rank
  }

  return {
    byAccount,
    eligibleCount: n,
    maxScore,
    top3: scoredList.slice(0, 3),
  }
}

export function formatScoreBreakdownTooltip(score: KpiEmployeeScore): string {
  if (!score.eligible || score.totalScore === null) {
    return 'Không xét xếp hạng vì Tổng KL (TK KPI + Bảo Trì + Swap) < 1'
  }
  const fmt = (v: number | null) => (v === null ? '—' : `${v}đ`)
  return [
    `Hạng #${score.rank}/${score.eligibleCount} · Tổng: ${score.totalScore}/${score.maxScore}đ`,
    `RT-TK: ${fmt(score.breakdown.rt_tk)} · RT-BT: ${fmt(score.breakdown.rt_bt)} · CLL30N: ${fmt(score.breakdown.cll30n)}`,
    `PS7N BT: ${fmt(score.breakdown.clps7n)} · PS7N TK: ${fmt(score.breakdown.clpn7n_tk)} · Tổng ĐH: ${fmt(score.breakdown.total_dh)}`,
  ].join('\n')
}
