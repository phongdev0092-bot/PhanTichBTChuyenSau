import React, { useEffect, useState } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { Copy, HelpCircle, Loader2, PlugZap, Save, X, Zap } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/contexts/LanguageContext'

interface BypassWebhookDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}

export const BypassWebhookDialog: React.FC<BypassWebhookDialogProps> = ({
  open,
  onOpenChange,
  onSaved,
}) => {
  const { t } = useLanguage()
  const [webhookUrl, setWebhookUrl] = useState('')
  const [appsScriptCode, setAppsScriptCode] = useState('')
  const [loading, setLoading] = useState(false)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    if (!open) return
    setTestMsg(null)
    setLoading(true)
    const controller = new AbortController()
    Promise.all([
      fetch('/api/bypass/config', { signal: controller.signal }).then((r) => r.json()),
      fetch('/api/bypass/template_script', { signal: controller.signal }).then((r) => r.json()),
    ])
      .then(([cfg, sc]) => {
        setWebhookUrl(cfg.webhook_url || '')
        setAppsScriptCode(sc.script || '')
      })
      .catch(() => {})
      .finally(() => setLoading(false))

    return () => controller.abort()
  }, [open])

  const handleTest = async () => {
    setTesting(true)
    setTestMsg(null)
    try {
      const res = await fetch('/api/bypass/test_webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ webhook_url: webhookUrl.trim() }),
      })
      const data = await res.json()
      setTestMsg({ ok: Boolean(data.success), text: data.message || '' })
    } catch (e) {
      setTestMsg({
        ok: false,
        text: `${t('common.error')}: ` + (e instanceof Error ? e.message : String(e)),
      })
    } finally {
      setTesting(false)
    }
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      const res = await fetch('/api/bypass/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ webhook_url: webhookUrl.trim() }),
      })
      const data = await res.json()
      toast.success(data.message || t('bypass.webhookSaveOk'))
      onSaved()
    } catch {
      toast.error(t('bypass.webhookSaveErr'))
    } finally {
      setSaving(false)
    }
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(appsScriptCode)
      toast.success(t('bypass.webhookCopyOk'))
    } catch {
      toast.error(t('bypass.webhookCopyErr'))
    }
  }

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs" />
        <DialogPrimitive.Content
          id="bpWebhookModal"
          className="fixed left-1/2 top-1/2 z-50 w-[96vw] max-w-3xl -translate-x-1/2 -translate-y-1/2 focus:outline-none"
        >
          <div className="flex max-h-[90vh] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl animate__animated animate__zoomIn animate__faster">
          {/* Header */}
          <div className="flex items-center justify-between gap-3 border-b border-border bg-gradient-to-r from-blue-50 to-sky-50 dark:from-slate-900 dark:to-sky-950/40 px-5 py-4">
            <div className="flex items-center gap-2.5">
              <PlugZap className="h-5 w-5 text-blue-600" />
              <DialogPrimitive.Title className="text-base font-extrabold text-blue-900 dark:text-blue-200">
                {t('bypass.webhookModalTitle')}
              </DialogPrimitive.Title>
            </div>
            <DialogPrimitive.Close className="rounded-lg border border-border bg-card p-1.5 text-muted-foreground hover:bg-muted">
              <X className="h-4 w-4" />
            </DialogPrimitive.Close>
          </div>

          {/* Body */}
          <div className="flex-1 space-y-4 overflow-y-auto p-5">
            <div>
              <label
                htmlFor="bpWebhookUrlInput"
                className="mb-1.5 block text-xs font-bold text-foreground"
              >
                {t('bypass.webhookUrlLabel')}
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="url"
                  id="bpWebhookUrlInput"
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  disabled={loading}
                  placeholder="https://script.google.com/macros/s/AKfycb.../exec"
                  className="h-9 flex-1 min-w-[240px] rounded-lg border border-border bg-background px-3 text-xs text-foreground focus:border-primary focus:outline-none"
                />
                <button
                  type="button"
                  disabled={testing || loading}
                  onClick={() => void handleTest()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-bold text-foreground hover:bg-muted disabled:opacity-50"
                >
                  {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
                  {t('bypass.webhookTestBtn')}
                </button>
                <button
                  type="button"
                  disabled={saving || loading}
                  onClick={() => void handleSave()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {t('common.save')}
                </button>
              </div>
              {testMsg && (
                <div
                  id="bpWebhookTestMsg"
                  className={cn(
                    'mt-1.5 text-xs font-semibold',
                    testMsg.ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
                  )}
                >
                  {testMsg.text}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-border bg-muted/40 p-4">
              <h4 className="mb-2 flex items-center gap-1.5 text-xs font-extrabold text-foreground">
                <HelpCircle className="h-4 w-4 text-blue-600" />
                {t('bypass.webhookGuideTitle')}
              </h4>
              <ol className="list-decimal space-y-1 pl-5 text-xs leading-relaxed text-muted-foreground">
                <li>{t('bypass.webhookStep1')}</li>
                <li>{t('bypass.webhookStep2')}</li>
                <li>{t('bypass.webhookStep3')}</li>
              </ol>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-xs font-bold text-foreground">
                  {t('bypass.webhookCodeLabel')}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-2.5 py-1 text-[11px] font-bold text-foreground hover:bg-muted"
                >
                  <Copy className="h-3 w-3" />
                  {t('bypass.webhookCopyBtn')}
                </button>
              </div>
              <textarea
                id="bpAppsScriptCode"
                readOnly
                value={appsScriptCode}
                className="h-40 w-full resize-y rounded-lg border border-border bg-slate-950 p-3 font-mono text-[11.5px] text-slate-100 focus:outline-none"
              />
            </div>
          </div>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
