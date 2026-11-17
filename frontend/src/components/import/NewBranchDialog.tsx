import React, { useState } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { Building2, Check, X } from 'lucide-react'
import { toast } from 'sonner'
import { useLanguage } from '@/contexts/LanguageContext'

interface NewBranchDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreateBranch: (name: string) => Promise<{ success: boolean; message?: string; error?: string }>
}

export const NewBranchDialog: React.FC<NewBranchDialogProps> = ({
  open,
  onOpenChange,
  onCreateBranch,
}) => {
  const { t } = useLanguage()
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)

  const handleSave = async () => {
    const trimmed = name.trim()
    if (!trimmed) {
      toast.warning(t('newBranch.warnEmpty'))
      return
    }
    setSaving(true)
    try {
      const d = await onCreateBranch(trimmed)
      if (d.success) {
        toast.success(d.message || t('newBranch.createOk', { name: trimmed }))
        setName('')
        onOpenChange(false)
      } else {
        toast.error(d.error || t('newBranch.createErr'))
      }
    } catch {
      toast.error(t('newBranch.connErr'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-xs" />
        <DialogPrimitive.Content
          id="newBranchModal"
          className="fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 focus:outline-none"
        >
          <div className="rounded-2xl border border-border bg-card p-5 shadow-2xl animate__animated animate__zoomIn animate__faster">
          <div className="flex items-center justify-between">
            <DialogPrimitive.Title className="flex items-center gap-2 text-base font-extrabold text-foreground">
              <Building2 className="h-4 w-4 text-emerald-600" />
              {t('newBranch.title')}
            </DialogPrimitive.Title>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="rounded-lg p-1 text-muted-foreground hover:bg-muted"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <DialogPrimitive.Description className="mt-1.5 text-xs text-muted-foreground">
            {t('newBranch.desc')}
          </DialogPrimitive.Description>

          <input
            type="text"
            id="newBranchNameInput"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleSave()
            }}
            placeholder={t('newBranch.placeholder')}
            autoFocus
            className="mt-4 h-10 w-full rounded-xl border border-border bg-background px-3 text-sm font-semibold text-foreground focus:border-primary focus:outline-none"
          />

          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => onOpenChange(false)}
              className="rounded-lg border border-border bg-background px-3.5 py-2 text-xs font-bold text-foreground hover:bg-muted"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              id="btnSaveNewBranch"
              disabled={saving}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              {saving ? t('newBranch.saving') : t('newBranch.saveBtn')}
            </button>
          </div>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
