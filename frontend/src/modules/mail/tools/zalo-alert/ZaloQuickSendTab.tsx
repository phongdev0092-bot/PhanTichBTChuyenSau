import React, { useMemo, useState } from 'react'
import { Loader2, Send } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { zaloAlertApi } from './api'
import { ZaloMessagePreview } from './ZaloMessagePreview'
import type {
  ZaloCurrentGroupResponse,
  ZaloGroupItem,
  ZaloMemberItem,
  ZaloMentionTarget,
  ZaloPreviewItem,
} from './types'

interface ZaloQuickSendTabProps {
  liveEnabled: boolean
  sidecarDown: boolean
  defaultGroupId: string
  defaultGroupName: string
  groups: ZaloGroupItem[]
  members: ZaloMemberItem[]
  onLoadGroups: () => void
  onSent: () => void
}

export const ZaloQuickSendTab: React.FC<ZaloQuickSendTabProps> = ({
  liveEnabled,
  sidecarDown,
  defaultGroupId,
  defaultGroupName,
  groups,
  members,
  onLoadGroups,
  onSent,
}) => {
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [groupId, setGroupId] = useState('')
  const [urgency, setUrgency] = useState<0 | 1 | 2>(0)
  const [mentionMode, setMentionMode] = useState<'none' | 'all' | 'uids'>('none')
  const [mentionUids, setMentionUids] = useState<ZaloMentionTarget[]>([])
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const [liveGroupInfo, setLiveGroupInfo] = useState<ZaloCurrentGroupResponse | null>(null)

  const selectedGroup = groups.find((g) => g.id === groupId)
  const targetGroupLabel = selectedGroup?.name || defaultGroupName || defaultGroupId || 'Chưa chọn nhóm'

  const previewItem: ZaloPreviewItem = useMemo(() => {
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

    const titleColor = urgency === 2 ? 'c_db342e' : urgency === 1 ? 'c_f27806' : 'c_15a85f'
    if (title.trim()) {
      append(title.trim(), ['b', titleColor])
      append('\n')
    }
    if (mentionMode === 'all') {
      addMention('-1', 'All')
      append(' ')
    } else if (mentionMode === 'uids' && mentionUids.length > 0) {
      mentionUids.forEach((m, idx) => {
        if (idx > 0) append(' ')
        addMention(m.uid, m.displayName || m.uid)
      })
      append('\n')
    }
    append(body.trim() || 'Nhập nội dung tin nhắn ở khung bên trái để xem trước hiển thị trên Zalo...')

    return {
      mailType: 'quick_send',
      targetGroupName: targetGroupLabel,
      date: new Date().toISOString(),
      msg,
      styles,
      mentions,
      urgency,
      hasAtAll: mentionMode === 'all',
      caseCount: 1,
    }
  }, [title, body, urgency, mentionMode, mentionUids, targetGroupLabel])

  const toggleUid = (m: ZaloMemberItem) => {
    const exists = mentionUids.some((x) => x.uid === m.id)
    setMentionUids(
      exists
        ? mentionUids.filter((x) => x.uid !== m.id)
        : [...mentionUids, { uid: m.id, displayName: m.displayName || m.zaloName || m.id }]
    )
  }

  const handleOpenConfirm = async () => {
    if (!body.trim()) {
      toast.warning('Vui lòng nhập nội dung tin nhắn cần gửi')
      return
    }
    if (!groupId) {
      const grp = await zaloAlertApi.getCurrentGroup()
      setLiveGroupInfo(grp)
    } else {
      setLiveGroupInfo(null)
    }
    setConfirmOpen(true)
  }

  const handleConfirmSend = async () => {
    setSending(true)
    const res = await zaloAlertApi.sendQuick({
      title: title.trim(),
      body: body.trim(),
      groupId: groupId || undefined,
      mentionMode,
      mentionUids: mentionMode === 'uids' ? mentionUids : [],
      urgency,
      confirm_send: true,
    })
    setSending(false)
    setConfirmOpen(false)
    if (res.ok) {
      toast.success('Đã gửi tin nhắn vào nhóm Zalo thành công!')
      setTitle('')
      setBody('')
      onSent()
    } else {
      toast.error(res.error || 'Gửi tin nhắn thất bại')
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-xs">
        <div>
          <h3 className="text-sm font-bold text-foreground">Soạn &amp; Gửi thông báo nhanh vào nhóm Zalo</h3>
          <p className="text-xs text-muted-foreground">
            Dùng khi bạn muốn bắn thông báo khẩn / nhắc việc trực tiếp từ giao diện web mà không cần chờ email.
          </p>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label className="text-[11.5px] font-medium text-muted-foreground">Nhóm nhận</label>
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
              value={groupId}
              onChange={(e) => setGroupId(e.target.value)}
              className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
            >
              <option value="">Nhóm chính ({defaultGroupName || defaultGroupId || 'Chưa chọn'})</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name} ({g.totalMember ?? 0} TV)
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-[11.5px] font-medium text-muted-foreground">Mức độ ưu tiên</label>
            <select
              value={urgency}
              onChange={(e) => setUrgency(Number(e.target.value) as 0 | 1 | 2)}
              className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
            >
              <option value={0}>Mặc định (Tiêu đề xanh)</option>
              <option value={1}>Quan trọng (Tiêu đề cam)</option>
              <option value={2}>Khẩn cấp (Tiêu đề đỏ)</option>
            </select>
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-[11.5px] font-medium text-muted-foreground">Tiêu đề (tùy chọn — sẽ in đậm &amp; tô màu)</label>
          <Input
            placeholder="VD: 🚨 NHẮC XỬ LÝ TỒN CA CHIỀU"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="h-8 text-xs"
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-[11.5px] font-medium text-muted-foreground">Tag người nhận</label>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['none', 'Không tag'],
                ['all', 'Tag @All'],
                ['uids', 'Chọn thành viên'],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                onClick={() => setMentionMode(m)}
                className={cn(
                  'rounded-md border px-2.5 py-1 text-xs font-medium',
                  mentionMode === m
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-border bg-card text-muted-foreground hover:bg-muted'
                )}
              >
                {label}
              </button>
            ))}
          </div>
          {mentionMode === 'uids' && (
            <div className="max-h-28 overflow-y-auto rounded-md border border-border bg-background p-1.5">
              {members.length === 0 ? (
                <p className="p-2 text-center text-[11px] text-muted-foreground">
                  Chưa có danh sách thành viên — vào tab Kết nối Zalo &amp; Ánh xạ KTV để đồng bộ.
                </p>
              ) : (
                <div className="flex flex-wrap gap-1">
                  {members.map((m) => {
                    const checked = mentionUids.some((x) => x.uid === m.id)
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => toggleUid(m)}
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

        <div className="space-y-1">
          <label className="text-[11.5px] font-medium text-muted-foreground">Nội dung tin nhắn *</label>
          <textarea
            rows={5}
            placeholder="Nhập nội dung cần gửi tới nhóm Zalo..."
            value={body}
            onChange={(e) => setBody(e.target.value)}
            className="w-full rounded-md border border-input bg-background p-2.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>

        <div className="flex items-center justify-between gap-2">
          {!liveEnabled && (
            <span className="text-[11px] text-amber-600 dark:text-amber-400">
              Cần ZALO_LIVE_SEND=true trong .env để gửi thật.
            </span>
          )}
          <Button
            size="sm"
            className="ml-auto bg-amber-600 text-white hover:bg-amber-700"
            onClick={() => void handleOpenConfirm()}
            disabled={!liveEnabled || sidecarDown || sending || !body.trim()}
          >
            {sending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-1.5 h-3.5 w-3.5" />}
            Gửi vào nhóm Zalo
          </Button>
        </div>
      </section>

      <div className="space-y-2">
        <p className="text-xs font-bold text-foreground">Xem trước tin nhắn sẽ hiện trên Zalo</p>
        <ZaloMessagePreview item={previewItem} />
      </div>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Xác nhận gửi thông báo vào Zalo</DialogTitle>
            <DialogDescription>Tin nhắn sẽ được gửi ngay tới nhóm Zalo bên dưới.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3 text-xs">
            <p>
              Nhóm nhận:{' '}
              <strong>
                {liveGroupInfo?.ok ? liveGroupInfo.liveGroupName || liveGroupInfo.groupId : targetGroupLabel}
              </strong>
              {liveGroupInfo?.ok && (
                <span className="ml-1 text-muted-foreground">({liveGroupInfo.memberCount ?? 0} thành viên)</span>
              )}
              {!liveGroupInfo && selectedGroup?.totalMember !== undefined && (
                <span className="ml-1 text-muted-foreground">({selectedGroup.totalMember} thành viên)</span>
              )}
            </p>
            {mentionMode === 'all' && (
              <p className="font-semibold text-red-600 dark:text-red-400">
                Cảnh báo: Tin nhắn có gắn @All (thông báo toàn bộ thành viên nhóm)!
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>Hủy</Button>
            <Button variant="destructive" onClick={() => void handleConfirmSend()} disabled={sending}>
              {sending ? 'Đang gửi...' : 'Xác nhận gửi'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
