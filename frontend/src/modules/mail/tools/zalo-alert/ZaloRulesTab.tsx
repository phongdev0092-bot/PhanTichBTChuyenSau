import React, { useMemo, useState } from 'react'
import {
  CheckCircle2,
  Edit3,
  Loader2,
  Plus,
  Save,
  Trash2,
  Wand2,
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { zaloAlertApi } from './api'
import { ZaloMessagePreview } from './ZaloMessagePreview'
import type {
  ZaloCustomRule,
  ZaloGroupItem,
  ZaloMemberItem,
  ZaloMentionTarget,
  ZaloPreviewItem,
  ZaloRulesConfig,
} from './types'

interface ZaloRulesTabProps {
  rules: ZaloRulesConfig | null
  loading: boolean
  members: ZaloMemberItem[]
  groups: ZaloGroupItem[]
  defaultGroupName: string
  sidecarDown: boolean
  onRulesSaved: (updated: ZaloRulesConfig) => void
  onLoadGroups: () => void
}

function buildLocalPreviewFromRule(rule: Omit<ZaloCustomRule, 'id'>, defaultGroupName: string): ZaloPreviewItem {
  const styles: ZaloPreviewItem['styles'] = []
  const mentions: ZaloPreviewItem['mentions'] = []
  let msg = ''
  const append = (text: string, sts: string[] = []) => {
    const start = msg.length
    msg += text
    for (const st of sts) {
      if (text.length > 0) styles.push({ start, len: text.length, st })
    }
  }
  const addMention = (uid: string, label: string) => {
    const t = `@${label}`
    const pos = msg.length
    append(t, ['b'])
    mentions.push({ pos, uid, len: t.length })
  }

  const titleColor = rule.urgency === 2 ? 'c_db342e' : rule.urgency === 1 ? 'c_f27806' : 'c_15a85f'
  append(`📢 ${rule.name || 'TÊN LUỒNG MỚI'}`, ['b', titleColor])
  append('\n')

  if (rule.mentionMode === 'all') {
    addMention('-1', 'All')
    append(' ')
  } else if (rule.mentionMode === 'uids' && rule.mentionUids.length > 0) {
    rule.mentionUids.forEach((m, idx) => {
      if (idx > 0) append(' ')
      addMention(m.uid, m.displayName || m.uid)
    })
    append('\n')
  }

  const renderedBody = (rule.template || '')
    .replace(/\{ten_luong\}/gi, rule.name || 'Tên luồng mới')
    .replace(/\{tieu_de\}/gi, `[Email minh họa] ${rule.subjectContains || 'Tiêu đề email'}`)
    .replace(/\{thoi_gian\}/gi, new Date().toLocaleString('vi-VN', { hour12: false }))
    .replace(/\{trich_doan\}/gi, 'Nội dung trích đoạn từ email thực tế sẽ hiển thị tại đây...')

  append(renderedBody)

  return {
    mailType: 'custom',
    ruleName: rule.name || 'Luồng mới',
    targetGroupName: rule.groupName || defaultGroupName || 'Nhóm nhận chính',
    date: new Date().toISOString(),
    msg,
    styles,
    mentions,
    urgency: rule.urgency,
    hasAtAll: rule.mentionMode === 'all',
    caseCount: 1,
  }
}

const EMPTY_DRAFT: Omit<ZaloCustomRule, 'id'> = {
  name: '',
  enabled: true,
  subjectContains: '',
  bodyContains: '',
  groupId: '',
  groupName: '',
  mentionMode: 'none',
  mentionUids: [],
  urgency: 1,
  template: '📧 Tiêu đề: {tieu_de}\n🕒 Thời gian: {thoi_gian}\n📝 Chi tiết:\n{trich_doan}',
}

export const ZaloRulesTab: React.FC<ZaloRulesTabProps> = ({
  rules,
  loading,
  members,
  groups,
  defaultGroupName,
  sidecarDown,
  onRulesSaved,
  onLoadGroups,
}) => {
  const [insideEnabled, setInsideEnabled] = useState(rules?.insideV5Enabled ?? true)
  const [patterns, setPatterns] = useState<string[]>(rules?.subjectPatterns ?? [])
  const [newPattern, setNewPattern] = useState('')
  const [socEnabled, setSocEnabled] = useState(rules?.socSrEnabled ?? true)
  const [socMinCount, setSocMinCount] = useState(rules?.socSrMinCount ?? 2)
  const [keywords, setKeywords] = useState<string[]>(rules?.assigneeKeywords ?? [])
  const [newKeyword, setNewKeyword] = useState('')
  const [maxAge, setMaxAge] = useState(rules?.maxAgeMinutes ?? 60)
  const [savingCore, setSavingCore] = useState(false)

  // Luồng mới (Custom Rules)
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null)
  const [draft, setDraft] = useState<Omit<ZaloCustomRule, 'id'>>(EMPTY_DRAFT)
  const [savingCustom, setSavingCustom] = useState(false)
  const [syncedFromProp, setSyncedFromProp] = useState<ZaloRulesConfig | null>(null)

  if (rules && rules !== syncedFromProp) {
    setSyncedFromProp(rules)
    setInsideEnabled(rules.insideV5Enabled)
    setPatterns(rules.subjectPatterns)
    setSocEnabled(rules.socSrEnabled)
    setSocMinCount(rules.socSrMinCount)
    setKeywords(rules.assigneeKeywords)
    setMaxAge(rules.maxAgeMinutes)
  }

  const customRules = rules?.customRules ?? []

  const liveDraftPreview = useMemo(
    () => buildLocalPreviewFromRule(draft, defaultGroupName),
    [draft, defaultGroupName]
  )

  const handleSaveCoreRules = async () => {
    if (patterns.length === 0) {
      toast.warning('Cần ít nhất 1 cụm tiêu đề cho [Inside New V5]')
      return
    }
    setSavingCore(true)
    const res = await zaloAlertApi.saveRules({
      insideV5Enabled: insideEnabled,
      subjectPatterns: patterns,
      socSrEnabled: socEnabled,
      socSrMinCount: Number(socMinCount) || 2,
      assigneeKeywords: keywords,
      maxAgeMinutes: Number(maxAge) || 60,
    })
    setSavingCore(false)
    if (res.ok && res.rules) {
      onRulesSaved(res.rules)
      toast.success('Đã lưu quy tắc lọc mail!')
    } else {
      toast.error(res.error || 'Lưu quy tắc thất bại')
    }
  }

  const handleAddPattern = () => {
    const val = newPattern.trim()
    if (!val) return
    if (patterns.includes(val)) return
    setPatterns([...patterns, val])
    setNewPattern('')
  }

  const handleAddKeyword = () => {
    const val = newKeyword.trim()
    if (!val) return
    if (keywords.includes(val)) return
    setKeywords([...keywords, val])
    setNewKeyword('')
  }

  const toggleMentionUid = (m: ZaloMemberItem) => {
    const exists = draft.mentionUids.some((x) => x.uid === m.id)
    const next: ZaloMentionTarget[] = exists
      ? draft.mentionUids.filter((x) => x.uid !== m.id)
      : [...draft.mentionUids, { uid: m.id, displayName: m.displayName || m.zaloName || m.id }]
    setDraft({ ...draft, mentionUids: next })
  }

  const insertToken = (token: string) => {
    setDraft((prev) => ({
      ...prev,
      template: prev.template ? `${prev.template}${prev.template.endsWith(' ') || prev.template.endsWith('\n') ? '' : ' '}${token}` : token,
    }))
  }

  const handleSaveCustomRule = async () => {
    if (!draft.name.trim()) {
      toast.warning('Vui lòng nhập tên luồng cảnh báo mới')
      return
    }
    if (!draft.subjectContains.trim()) {
      toast.warning('Vui lòng nhập cụm từ cần khớp trong tiêu đề email')
      return
    }
    if (!draft.template.trim()) {
      toast.warning('Vui lòng nhập mẫu nội dung tin nhắn')
      return
    }

    const nextRules: ZaloCustomRule[] = editingRuleId
      ? customRules.map((r) => (r.id === editingRuleId ? { ...draft, id: editingRuleId } : r))
      : [...customRules, { ...draft, id: `rule-${Date.now()}` }]

    setSavingCustom(true)
    const res = await zaloAlertApi.saveRules({ customRules: nextRules })
    setSavingCustom(false)
    if (res.ok && res.rules) {
      onRulesSaved(res.rules)
      setEditingRuleId(null)
      setDraft(EMPTY_DRAFT)
      toast.success(editingRuleId ? 'Đã cập nhật luồng cảnh báo' : 'Đã tạo luồng cảnh báo mới!')
    } else {
      toast.error(res.error || 'Không lưu được luồng mới')
    }
  }

  const handleToggleCustomRule = async (ruleId: string) => {
    const nextRules = customRules.map((r) => (r.id === ruleId ? { ...r, enabled: !r.enabled } : r))
    const res = await zaloAlertApi.saveRules({ customRules: nextRules })
    if (res.ok && res.rules) {
      onRulesSaved(res.rules)
      toast.success('Đã cập nhật trạng thái luồng')
    } else {
      toast.error(res.error || 'Cập nhật thất bại')
    }
  }

  const handleDeleteCustomRule = async (ruleId: string) => {
    const nextRules = customRules.filter((r) => r.id !== ruleId)
    const res = await zaloAlertApi.saveRules({ customRules: nextRules })
    if (res.ok && res.rules) {
      onRulesSaved(res.rules)
      if (editingRuleId === ruleId) {
        setEditingRuleId(null)
        setDraft(EMPTY_DRAFT)
      }
      toast.success('Đã xóa luồng cảnh báo')
    } else {
      toast.error(res.error || 'Xóa thất bại')
    }
  }

  if (loading && !rules) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-44 w-full rounded-xl" />
        <Skeleton className="h-56 w-full rounded-xl" />
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* PHẦN A: CHỈNH 2 LUỒNG MẶC ĐỊNH */}
      <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
          <div>
            <h3 className="text-sm font-bold text-foreground">1. Quy tắc 2 luồng gốc (Inside New V5 &amp; SOC - SR)</h3>
            <p className="text-xs text-muted-foreground">
              Chỉnh trực tiếp trên giao diện, tự lưu vào cấu hình runtime mà không cần sửa file .env.
            </p>
          </div>
          <Button size="sm" onClick={() => void handleSaveCoreRules()} disabled={savingCore || sidecarDown}>
            {savingCore ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1.5 h-3.5 w-3.5" />}
            Lưu quy tắc
          </Button>
        </div>

        <div className="grid gap-3 lg:grid-cols-2">
          {/* Luồng Inside New V5 */}
          <div className="space-y-2.5 rounded-lg border border-border bg-muted/20 p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-foreground">Luồng [Inside New V5]</span>
              <label className="flex cursor-pointer items-center gap-1.5 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={insideEnabled}
                  onChange={(e) => setInsideEnabled(e.target.checked)}
                  className="h-3.5 w-3.5"
                />
                {insideEnabled ? 'Đang bật' : 'Đang tắt'}
              </label>
            </div>
            <p className="text-[11.5px] text-muted-foreground">
              Bắt email có tiêu đề chứa <code>{rules?.subjectPrefix || '[Inside New V5]'}</code> và 1 trong các cụm sau:
            </p>
            <div className="flex flex-wrap gap-1.5">
              {patterns.map((p) => (
                <Badge key={p} variant="secondary" className="gap-1 pr-1 text-[11px]">
                  <span>{p}</span>
                  <button
                    type="button"
                    onClick={() => setPatterns(patterns.filter((x) => x !== p))}
                    className="rounded px-1 text-muted-foreground hover:text-destructive"
                    title="Xóa cụm này"
                  >
                    ×
                  </button>
                </Badge>
              ))}
            </div>
            <div className="flex gap-1.5">
              <Input
                placeholder="Thêm cụm tiêu đề cần bắt..."
                value={newPattern}
                onChange={(e) => setNewPattern(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleAddPattern()}
                className="h-8 text-xs"
              />
              <Button size="sm" variant="outline" className="h-8" onClick={handleAddPattern}>
                <Plus className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>

          {/* Luồng SOC - SR */}
          <div className="space-y-2.5 rounded-lg border border-border bg-muted/20 p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-foreground">Luồng [SOC - SR]</span>
              <label className="flex cursor-pointer items-center gap-1.5 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={socEnabled}
                  onChange={(e) => setSocEnabled(e.target.checked)}
                  className="h-3.5 w-3.5"
                />
                {socEnabled ? 'Đang bật' : 'Đang tắt'}
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1 text-[11.5px] text-muted-foreground">
                <span>Bắt từ Lần &gt;=</span>
                <Input
                  type="number"
                  min={1}
                  max={20}
                  value={socMinCount}
                  onChange={(e) => setSocMinCount(Number(e.target.value))}
                  className="h-8 text-xs"
                />
              </label>
              <label className="space-y-1 text-[11.5px] text-muted-foreground">
                <span>Cửa sổ quét mail (phút)</span>
                <Input
                  type="number"
                  min={5}
                  max={1440}
                  value={maxAge}
                  onChange={(e) => setMaxAge(Number(e.target.value))}
                  className="h-8 text-xs"
                />
              </label>
            </div>
            <div className="space-y-1.5">
              <span className="text-[11.5px] text-muted-foreground">Từ khóa người phụ trách trong nội dung mail:</span>
              <div className="flex flex-wrap gap-1.5">
                {keywords.length === 0 ? (
                  <span className="text-[11px] italic text-amber-600 dark:text-amber-400">
                    Chưa có từ khóa (mail SOC-SR sẽ không khớp)
                  </span>
                ) : (
                  keywords.map((kw) => (
                    <Badge key={kw} variant="secondary" className="gap-1 pr-1 text-[11px]">
                      <span>{kw}</span>
                      <button
                        type="button"
                        onClick={() => setKeywords(keywords.filter((x) => x !== kw))}
                        className="rounded px-1 text-muted-foreground hover:text-destructive"
                      >
                        ×
                      </button>
                    </Badge>
                  ))
                )}
              </div>
              <div className="flex gap-1.5">
                <Input
                  placeholder="Thêm tên / account phụ trách..."
                  value={newKeyword}
                  onChange={(e) => setNewKeyword(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleAddKeyword()}
                  className="h-8 text-xs"
                />
                <Button size="sm" variant="outline" className="h-8" onClick={handleAddKeyword}>
                  <Plus className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* PHẦN B: TẠO LUỒNG CẢNH BÁO MAIL -> ZALO MỚI */}
      <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-xs">
        <div className="border-b border-border pb-2.5">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-foreground">
            <Wand2 className="h-4 w-4 text-primary" />
            2. Tạo luồng cảnh báo Mail → Zalo mới ({customRules.length} luồng)
          </h3>
          <p className="text-xs text-muted-foreground">
            Khi có thêm loại email cảnh báo mới cần tự động bắn sang Zalo, bạn tự định nghĩa điều kiện và mẫu tin ngay tại đây.
          </p>
        </div>

        {/* Danh sách luồng đã tạo */}
        {customRules.length > 0 && (
          <div className="space-y-1.5">
            {customRules.map((rule) => (
              <div
                key={rule.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant={rule.enabled ? 'default' : 'secondary'} className="text-[10px]">
                      {rule.enabled ? 'Đang bật' : 'Tạm tắt'}
                    </Badge>
                    <span className="font-bold text-foreground">{rule.name}</span>
                    <span className="text-muted-foreground">
                      → {rule.groupName || defaultGroupName || 'Nhóm nhận chính'}
                    </span>
                  </div>
                  <p className="truncate text-[11px] text-muted-foreground">
                    Tiêu đề chứa: <strong>{rule.subjectContains}</strong>
                    {rule.bodyContains ? ` · Nội dung chứa: ${rule.bodyContains}` : ''}
                    {rule.mentionMode === 'all'
                      ? ' · Tag @All'
                      : rule.mentionMode === 'uids'
                        ? ` · Tag ${rule.mentionUids.length} người`
                        : ''}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <Button size="sm" variant="outline" className="h-7 px-2 text-[11px]" onClick={() => void handleToggleCustomRule(rule.id)}>
                    {rule.enabled ? 'Tắt' : 'Bật'}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0"
                    onClick={() => {
                      setEditingRuleId(rule.id)
                      setDraft({
                        name: rule.name,
                        enabled: rule.enabled,
                        subjectContains: rule.subjectContains,
                        bodyContains: rule.bodyContains,
                        groupId: rule.groupId,
                        groupName: rule.groupName,
                        mentionMode: rule.mentionMode,
                        mentionUids: rule.mentionUids,
                        urgency: rule.urgency,
                        template: rule.template,
                      })
                    }}
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0 text-destructive"
                    onClick={() => void handleDeleteCustomRule(rule.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Form tạo / sửa luồng mới + Xem trước trực tiếp */}
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-2.5 rounded-lg border border-border bg-muted/10 p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-foreground">
                {editingRuleId ? 'Đang sửa luồng cảnh báo' : 'Thêm luồng cảnh báo mới'}
              </span>
              {editingRuleId && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-[11px]"
                  onClick={() => {
                    setEditingRuleId(null)
                    setDraft(EMPTY_DRAFT)
                  }}
                >
                  Hủy sửa
                </Button>
              )}
            </div>

            <div className="space-y-1">
              <label className="text-[11.5px] font-medium text-muted-foreground">Tên luồng *</label>
              <Input
                placeholder="VD: Cảnh báo sự cố VIP / Báo cáo tồn ca"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                className="h-8 text-xs"
              />
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-[11.5px] font-medium text-muted-foreground">Tiêu đề email chứa *</label>
                <Input
                  placeholder="VD: [CẢNH BÁO VIP]"
                  value={draft.subjectContains}
                  onChange={(e) => setDraft({ ...draft, subjectContains: e.target.value })}
                  className="h-8 text-xs"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11.5px] font-medium text-muted-foreground">Nội dung chứa (tùy chọn)</label>
                <Input
                  placeholder="VD: Phước Long"
                  value={draft.bodyContains}
                  onChange={(e) => setDraft({ ...draft, bodyContains: e.target.value })}
                  className="h-8 text-xs"
                />
              </div>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="text-[11.5px] font-medium text-muted-foreground">Nhóm Zalo nhận</label>
                  {groups.length === 0 && (
                    <button
                      type="button"
                      onClick={onLoadGroups}
                      className="text-[11px] font-medium text-primary hover:underline"
                    >
                      Tải DS nhóm
                    </button>
                  )}
                </div>
                <select
                  value={draft.groupId}
                  onChange={(e) => {
                    const g = groups.find((x) => x.id === e.target.value)
                    setDraft({ ...draft, groupId: e.target.value, groupName: g?.name || '' })
                  }}
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
                >
                  <option value="">Mặc định ({defaultGroupName || 'Nhóm nhận chính'})</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[11.5px] font-medium text-muted-foreground">Mức độ ưu tiên</label>
                <select
                  value={draft.urgency}
                  onChange={(e) => setDraft({ ...draft, urgency: Number(e.target.value) as 0 | 1 | 2 })}
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
                >
                  <option value={0}>Mặc định (Xanh)</option>
                  <option value={1}>Quan trọng (Cam)</option>
                  <option value={2}>Khẩn cấp (Đỏ)</option>
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11.5px] font-medium text-muted-foreground">Tag người nhận trên Zalo</label>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ['none', 'Không tag'],
                    ['all', 'Tag @All cả nhóm'],
                    ['uids', 'Chọn thành viên'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setDraft({ ...draft, mentionMode: mode })}
                    className={cn(
                      'rounded-md border px-2.5 py-1 text-xs font-medium',
                      draft.mentionMode === mode
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-border bg-card text-muted-foreground hover:bg-muted'
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {draft.mentionMode === 'uids' && (
                <div className="max-h-28 overflow-y-auto rounded-md border border-border bg-background p-1.5">
                  {members.length === 0 ? (
                    <p className="p-2 text-center text-[11px] text-muted-foreground">
                      Chưa đồng bộ danh sách thành viên nhóm (xem tab Kết nối Zalo &amp; Ánh xạ KTV).
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-1">
                      {members.map((m) => {
                        const checked = draft.mentionUids.some((x) => x.uid === m.id)
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => toggleMentionUid(m)}
                            className={cn(
                              'rounded px-2 py-0.5 text-[11px]',
                              checked
                                ? 'bg-sky-500/20 font-semibold text-sky-700 ring-1 ring-sky-500/40 dark:text-sky-300'
                                : 'bg-muted text-muted-foreground hover:text-foreground'
                            )}
                          >
                            {checked ? '✓ ' : ''}
                            {m.displayName || m.zaloName}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <label className="text-[11.5px] font-medium text-muted-foreground">Mẫu tin nhắn gửi Zalo *</label>
                <div className="flex flex-wrap gap-1">
                  {['{ten_luong}', '{tieu_de}', '{thoi_gian}', '{trich_doan}'].map((tok) => (
                    <button
                      key={tok}
                      type="button"
                      onClick={() => insertToken(tok)}
                      className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] hover:bg-primary/10 hover:text-primary"
                    >
                      +{tok}
                    </button>
                  ))}
                </div>
              </div>
              <textarea
                rows={4}
                value={draft.template}
                onChange={(e) => setDraft({ ...draft, template: e.target.value })}
                className="w-full rounded-md border border-input bg-background p-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>

            <Button size="sm" onClick={() => void handleSaveCustomRule()} disabled={savingCustom || sidecarDown}>
              {savingCustom ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />}
              {editingRuleId ? 'Lưu thay đổi luồng' : 'Thêm luồng cảnh báo'}
            </Button>
          </div>

          {/* Cột phải: Xem trước tin nhắn ngay khi gõ */}
          <div className="space-y-2">
            <p className="text-xs font-bold text-foreground">Xem trước tin nhắn Zalo của luồng này</p>
            <ZaloMessagePreview item={liveDraftPreview} isDemo />
            <p className="text-[11px] text-muted-foreground">
              Khi có email mới khớp điều kiện tiêu đề/nội dung, hệ thống sẽ tự điền các biến <code>{'{tieu_de}'}</code>,{' '}
              <code>{'{thoi_gian}'}</code>, <code>{'{trich_doan}'}</code> và gửi vào nhóm đã chọn.
            </p>
          </div>
        </div>
      </section>
    </div>
  )
}
