import React from 'react'
import { AlertTriangle, BellRing, Info } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import type { ZaloPreviewItem } from './types'

interface ZaloMessagePreviewProps {
  item: ZaloPreviewItem
  index: number
}

function getUrgencyMeta(urgency: number) {
  if (urgency === 2) {
    return {
      label: 'KHẨN CẤP',
      cls: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300',
      icon: AlertTriangle,
    }
  }
  if (urgency === 1) {
    return {
      label: 'QUAN TRỌNG',
      cls: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
      icon: BellRing,
    }
  }
  return {
    label: 'MẶC ĐỊNH',
    cls: 'border-border bg-muted text-muted-foreground',
    icon: Info,
  }
}

export const ZaloMessagePreview: React.FC<ZaloMessagePreviewProps> = ({ item, index }) => {
  const urgencyMeta = getUrgencyMeta(item.urgency)
  const UrgencyIcon = urgencyMeta.icon

  // Chia chuỗi thành các đoạn nhỏ theo biên styles + mentions để render chính xác
  const text = item.msg || ''
  const boundaries = new Set<number>([0, text.length])

  for (const s of item.styles || []) {
    if (s.start >= 0 && s.start <= text.length) boundaries.add(s.start)
    const end = s.start + s.len
    if (end >= 0 && end <= text.length) boundaries.add(end)
  }
  for (const m of item.mentions || []) {
    if (m.pos >= 0 && m.pos <= text.length) boundaries.add(m.pos)
    const end = m.pos + m.len
    if (end >= 0 && end <= text.length) boundaries.add(end)
  }

  const points = Array.from(boundaries).sort((a, b) => a - b)

  const segments = []
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i]
    const end = points[i + 1]
    if (start >= end) continue
    const slice = text.slice(start, end)

    const activeStyles = (item.styles || [])
      .filter((s) => start >= s.start && end <= s.start + s.len)
      .map((s) => s.st)

    const mention = (item.mentions || []).find((m) => start >= m.pos && end <= m.pos + m.len)

    const isBold = activeStyles.some((st) => st === 'b' || st === 'bold')
    const isRed = activeStyles.some((st) => st.includes('db342e') || st.toLowerCase().includes('red'))
    const isOrange = activeStyles.some((st) => st.includes('f27806') || st.toLowerCase().includes('orange'))
    const isGreen = activeStyles.some((st) => st.includes('15a85f') || st.toLowerCase().includes('green'))

    if (mention) {
      const isAtAll = String(mention.uid) === '-1'
      segments.push(
        <span
          key={`${start}-${end}`}
          className={cn(
            'mx-0.5 inline-flex items-center rounded px-1.5 py-0.5 text-[11.5px] font-semibold',
            isAtAll
              ? 'bg-red-500/15 text-red-700 ring-1 ring-red-500/30 dark:text-red-300'
              : 'bg-sky-500/15 text-sky-700 ring-1 ring-sky-500/30 dark:text-sky-300'
          )}
        >
          {slice}
        </span>
      )
      continue
    }

    segments.push(
      <span
        key={`${start}-${end}`}
        className={cn(
          isBold && 'font-bold',
          isRed && 'text-red-600 dark:text-red-400',
          isOrange && 'text-amber-600 dark:text-amber-400',
          isGreen && 'text-emerald-600 dark:text-emerald-400'
        )}
      >
        {slice}
      </span>
    )
  }

  return (
    <div className="rounded-lg border border-border bg-card p-3 shadow-xs">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline" className="font-mono text-[11px]">
            #{index + 1} · {item.mailType === 'soc_sr' ? 'SOC - SR' : 'Inside New V5'}
          </Badge>
          <Badge variant="secondary" className="text-[11px]">
            {item.caseCount} ca vụ
          </Badge>
          {item.hasAtAll && (
            <Badge className="border-red-500/40 bg-red-500/15 text-[11px] text-red-700 dark:text-red-300" variant="outline">
              Có @All
            </Badge>
          )}
        </div>
        <Badge variant="outline" className={cn('inline-flex items-center gap-1 text-[11px]', urgencyMeta.cls)}>
          <UrgencyIcon className="h-3 w-3" />
          {urgencyMeta.label}
        </Badge>
      </div>

      <div className="whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2.5 font-sans text-[12.5px] leading-relaxed text-foreground">
        {segments}
      </div>
    </div>
  )
}
