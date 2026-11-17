import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import {
  Check,
  CloudUpload,
  Download,
  FileSpreadsheet,
  FolderOpen,
  Info,
  ListChecks,
  PenSquare,
  Plus,
  ShieldCheck,
  Trash2,
  Upload,
  UserPlus,
  Users,
  UserCheck,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/contexts/LanguageContext'
import { StatusBadge } from '@/components/common/StatusBadge'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'

interface CaptainMappingDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  branch: string
  onSaved: () => void
}

type CapModalTab = 'file' | 'manual' | 'list'

interface CapApiResponse {
  success: boolean
  captains?: string[]
  captains_map?: Record<string, string[]>
  available_employees?: string[]
  unassigned_employees?: string[]
  message?: string
  error?: string
}

export const CaptainMappingDialog: React.FC<CaptainMappingDialogProps> = ({
  open,
  onOpenChange,
  branch,
  onSaved,
}) => {
  const { t } = useLanguage()
  const [activeTab, setActiveTab] = useState<CapModalTab>('file')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)

  const [availableEmployees, setAvailableEmployees] = useState<string[]>([])
  const [capDraftMap, setCapDraftMap] = useState<Record<string, string[]>>({})
  const [activeCapName, setActiveCapName] = useState<string | null>(null)

  // Tab 1: File upload
  const capFileInputRef = useRef<HTMLInputElement>(null)
  const [capSelectedFile, setCapSelectedFile] = useState<File | null>(null)
  const [capDragActive, setCapDragActive] = useState(false)

  // Tab 2: Manual
  const [newCapInput, setNewCapInput] = useState('')
  const [empSearch, setEmpSearch] = useState('')
  const [checkedEmps, setCheckedEmps] = useState<Set<string>>(new Set())

  // Confirm dialogs replacing legacy confirm()
  const [confirmDeleteCap, setConfirmDeleteCap] = useState(false)
  const [confirmClearAll, setConfirmClearAll] = useState(false)

  const fetchCaptainData = useCallback(async () => {
    setLoading(true)
    try {
      let url = '/api/team_captains?force=1'
      if (branch) url += `&branch=${encodeURIComponent(branch)}`
      const r = await fetch(url)
      const d: CapApiResponse = await r.json()
      if (d.success) {
        const nextDraft: Record<string, string[]> = {}
        for (const [k, v] of Object.entries(d.captains_map || {})) {
          nextDraft[k] = [...v]
        }
        setCapDraftMap(nextDraft)
        setAvailableEmployees(d.available_employees || [])
        setActiveCapName(d.captains && d.captains.length > 0 ? d.captains[0] : null)
        setCheckedEmps(new Set())
      } else {
        toast.error(d.error || t('captainModal.errLoad'))
      }
    } catch {
      toast.error(t('captainModal.errLoad'))
    } finally {
      setLoading(false)
    }
  }, [branch, t])

  useEffect(() => {
    if (open) {
      setActiveTab('file')
      setCapSelectedFile(null)
      setEmpSearch('')
      setCheckedEmps(new Set())
      void fetchCaptainData()
    }
  }, [open, fetchCaptainData])

  const sortedCaptains = useMemo(() => Object.keys(capDraftMap).sort(), [capDraftMap])

  // Ensure activeCapName stays valid
  useEffect(() => {
    if (sortedCaptains.length === 0) {
      setActiveCapName(null)
    } else if (!activeCapName || !capDraftMap[activeCapName]) {
      setActiveCapName(sortedCaptains[0])
    }
  }, [sortedCaptains, activeCapName, capDraftMap])

  const allAssignedSet = useMemo(() => {
    const s = new Set<string>()
    for (const emps of Object.values(capDraftMap)) {
      emps.forEach((e) => s.add(e))
    }
    return s
  }, [capDraftMap])

  const unassignedCandidates = useMemo(() => {
    const currentMembers = activeCapName ? capDraftMap[activeCapName] || [] : []
    const q = empSearch.toLowerCase().trim()
    return availableEmployees.filter((e) => {
      if (currentMembers.includes(e)) return false
      if (!q) return !allAssignedSet.has(e)
      return e.toLowerCase().includes(q)
    })
  }, [availableEmployees, activeCapName, capDraftMap, empSearch, allAssignedSet])

  const totalUnassignedCount = useMemo(
    () => availableEmployees.filter((e) => !allAssignedSet.has(e)).length,
    [availableEmployees, allAssignedSet]
  )

  const handlePickCapFile = (file: File | undefined) => {
    if (!file) return
    const lower = file.name.toLowerCase()
    if (!lower.endsWith('.xlsx') && !lower.endsWith('.xls') && !lower.endsWith('.csv')) {
      toast.warning(t('captainModal.warnFileExt'))
      return
    }
    setCapSelectedFile(file)
  }

  const downloadCaptainTemplate = () => {
    window.location.href = '/api/team_captains/template'
  }

  const exportCaptainExcel = () => {
    let url = '/api/team_captains/export'
    if (branch) url += `?branch=${encodeURIComponent(branch)}`
    window.location.href = url
  }

  const uploadCaptainFile = async () => {
    if (!capSelectedFile) {
      toast.warning(t('captainModal.warnPickFile'))
      return
    }
    setUploading(true)
    const fd = new FormData()
    fd.append('file', capSelectedFile)
    if (branch) fd.append('branch', branch)

    try {
      const r = await fetch('/api/team_captains/import', {
        method: 'POST',
        body: fd,
      })
      const d: CapApiResponse = await r.json()
      if (d.success) {
        toast.success(d.message || t('captainModal.uploadOk'))
        setCapSelectedFile(null)
        await fetchCaptainData()
        onSaved()
        setActiveTab('list')
      } else {
        toast.error(d.error || t('captainModal.uploadErr'))
      }
    } catch {
      toast.error(t('captainModal.uploadConnErr'))
    } finally {
      setUploading(false)
    }
  }

  const addNewCaptainDraft = () => {
    const val = newCapInput.trim()
    if (!val) {
      toast.warning(t('captainModal.warnCapName'))
      return
    }
    if (capDraftMap[val]) {
      toast.warning(t('captainModal.warnCapExists'))
      return
    }
    setCapDraftMap((prev) => ({ ...prev, [val]: [] }))
    setActiveCapName(val)
    setNewCapInput('')
    setCheckedEmps(new Set())
    toast.info(t('captainModal.addedCapToast', { name: val }))
  }

  const deleteActiveCaptainDraft = () => {
    if (!activeCapName) return
    const removing = activeCapName
    setCapDraftMap((prev) => {
      const next = { ...prev }
      delete next[removing]
      return next
    })
    setCheckedEmps(new Set())
    setConfirmDeleteCap(false)
  }

  const removeMemberFromDraft = (capName: string, emp: string) => {
    setCapDraftMap((prev) => {
      if (!prev[capName]) return prev
      return {
        ...prev,
        [capName]: prev[capName].filter((e) => e !== emp),
      }
    })
  }

  const toggleCandidate = (emp: string) => {
    setCheckedEmps((prev) => {
      const next = new Set(prev)
      if (next.has(emp)) next.delete(emp)
      else next.add(emp)
      return next
    })
  }

  const toggleSelectAllUnassigned = (checked: boolean) => {
    if (checked) {
      setCheckedEmps(new Set(unassignedCandidates))
    } else {
      setCheckedEmps(new Set())
    }
  }

  const assignCheckedEmpsToActiveCap = () => {
    if (!activeCapName) {
      toast.warning(t('captainModal.warnPickCap'))
      return
    }
    const checked = Array.from(checkedEmps)
    if (checked.length === 0) {
      toast.warning(t('captainModal.warnPickEmp'))
      return
    }
    setCapDraftMap((prev) => {
      const next: Record<string, string[]> = {}
      for (const [c, emps] of Object.entries(prev)) {
        next[c] = emps.filter((e) => !checkedEmps.has(e))
      }
      const cur = next[activeCapName] || []
      checked.forEach((emp) => {
        if (!cur.includes(emp)) cur.push(emp)
      })
      next[activeCapName] = cur
      return next
    })
    setCheckedEmps(new Set())
    toast.success(t('captainModal.assignedToast', { count: checked.length, cap: activeCapName }))
  }

  const clearAllCaptainsDraft = () => {
    setCapDraftMap({})
    setActiveCapName(null)
    setCheckedEmps(new Set())
    setConfirmClearAll(false)
    toast.warning(t('captainModal.clearedToast'))
  }

  const saveCaptainMapping = async () => {
    setSaving(true)
    try {
      const r = await fetch('/api/team_captains/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          captains_map: capDraftMap,
          branch: branch || undefined,
        }),
      })
      const d: CapApiResponse = await r.json()
      if (d.success) {
        toast.success(d.message || t('captainModal.saveOk'))
        onSaved()
        onOpenChange(false)
      } else {
        toast.error(d.error || t('captainModal.saveErr'))
      }
    } catch {
      toast.error(t('captainModal.saveConnErr'))
    } finally {
      setSaving(false)
    }
  }

  const activeMembers = activeCapName ? capDraftMap[activeCapName] || [] : []

  return (
    <>
      <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs" />
          <DialogPrimitive.Content
            id="captainMappingModal"
            className="fixed left-1/2 top-1/2 z-50 w-[96vw] max-w-5xl -translate-x-1/2 -translate-y-1/2 focus:outline-none"
          >
            <div className="flex max-h-[92vh] flex-col rounded-2xl border border-border bg-card p-6 shadow-2xl animate__animated animate__zoomIn animate__faster">
            {/* Header */}
            <div className="flex items-start justify-between gap-3 border-b border-border pb-3.5">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-violet-600 to-purple-600 text-white shadow-sm">
                  <Users className="h-5 w-5" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <DialogPrimitive.Title className="text-base font-extrabold text-foreground">
                      {t('captainModal.title')}
                    </DialogPrimitive.Title>
                    <StatusBadge variant="info" id="capModalBranchBadge">
                      {t('captainModal.branchBadge', {
                        branch: branch || t('captainModal.defaultSharedBranch'),
                      })}
                    </StatusBadge>
                  </div>
                  <DialogPrimitive.Description className="mt-0.5 text-xs text-muted-foreground">
                    {t('captainModal.desc')}
                  </DialogPrimitive.Description>
                </div>
              </div>
              <DialogPrimitive.Close className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted transition-colors">
                <X className="h-4 w-4" />
              </DialogPrimitive.Close>
            </div>

            {/* Tabs */}
            <div className="mt-3 flex flex-wrap gap-1 border-b border-border">
              <button
                type="button"
                id="capTabBtn-file"
                onClick={() => setActiveTab('file')}
                className={cn(
                  'inline-flex items-center gap-1.5 border-b-2 px-4 py-2 text-xs font-bold transition-colors',
                  activeTab === 'file'
                    ? 'border-primary text-primary'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                )}
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                {t('captainModal.tabFile')}
              </button>
              <button
                type="button"
                id="capTabBtn-manual"
                onClick={() => setActiveTab('manual')}
                className={cn(
                  'inline-flex items-center gap-1.5 border-b-2 px-4 py-2 text-xs font-bold transition-colors',
                  activeTab === 'manual'
                    ? 'border-primary text-primary'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                )}
              >
                <PenSquare className="h-3.5 w-3.5" />
                {t('captainModal.tabManual')}
              </button>
              <button
                type="button"
                id="capTabBtn-list"
                onClick={() => setActiveTab('list')}
                className={cn(
                  'inline-flex items-center gap-1.5 border-b-2 px-4 py-2 text-xs font-bold transition-colors',
                  activeTab === 'list'
                    ? 'border-primary text-primary'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                )}
              >
                <ListChecks className="h-3.5 w-3.5" />
                {t('captainModal.tabList')}
              </button>
            </div>

            {/* Body */}
            <div className="mt-4 flex-1 overflow-y-auto pr-1">
              {loading ? (
                <div className="space-y-3 py-8">
                  <div className="h-12 rounded-xl bg-muted/50 animate-pulse" />
                  <div className="h-36 rounded-xl bg-muted/50 animate-pulse" />
                </div>
              ) : activeTab === 'file' ? (
                <div id="capTabContent-file" className="space-y-4">
                  <input
                    ref={capFileInputRef}
                    type="file"
                    id="capFileInput"
                    accept=".xlsx,.xls,.csv"
                    className="hidden"
                    onChange={(e) => handlePickCapFile(e.target.files?.[0])}
                  />
                  <div
                    id="capDropzone"
                    onClick={() => capFileInputRef.current?.click()}
                    onDragOver={(e) => {
                      e.preventDefault()
                      setCapDragActive(true)
                    }}
                    onDragLeave={() => setCapDragActive(false)}
                    onDrop={(e) => {
                      e.preventDefault()
                      setCapDragActive(false)
                      handlePickCapFile(e.dataTransfer.files?.[0])
                    }}
                    className={cn(
                      'cursor-pointer rounded-xl border-2 border-dashed p-6 text-center transition-colors',
                      capDragActive
                        ? 'border-violet-500 bg-violet-50/70 dark:bg-violet-950/30'
                        : 'border-border bg-muted/25 hover:border-violet-400'
                    )}
                  >
                    <CloudUpload className="mx-auto mb-2 h-10 w-10 text-violet-600" />
                    <div className="text-sm font-bold text-foreground">
                      {t('captainModal.dropzoneTitle')}
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {t('captainModal.dropzoneDescPrefix')}{' '}
                      <strong>{t('captainModal.dropzoneCol1')}</strong>{' '}
                      {t('captainModal.dropzoneAnd')}{' '}
                      <strong>{t('captainModal.dropzoneCol2')}</strong>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        capFileInputRef.current?.click()
                      }}
                      className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-4 py-2 text-xs font-bold text-white hover:bg-violet-700"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      {t('captainModal.pickFileBtn')}
                    </button>
                    {capSelectedFile && (
                      <div
                        id="capSelectedFileName"
                        className="mt-2.5 text-xs font-bold text-emerald-700 dark:text-emerald-400"
                      >
                        {t('captainModal.selectedFile', {
                          name: capSelectedFile.name,
                          kb: Math.round(capSelectedFile.size / 1024),
                        })}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 dark:border-emerald-800 dark:bg-emerald-950/25 px-4 py-3">
                    <div className="flex items-center gap-2.5 text-xs text-emerald-900 dark:text-emerald-200">
                      <Info className="h-4 w-4 shrink-0 text-emerald-600" />
                      <span>
                        <strong>{t('captainModal.formatLabel')}</strong>{' '}
                        {t('captainModal.formatDescPrefix')}{' '}
                        <code>{t('captainModal.dropzoneCol1')}</code>
                        {t('captainModal.formatDescMid')}{' '}
                        <code>{t('captainModal.dropzoneCol2')}</code>{' '}
                        {t('captainModal.formatDescSuffix')}{' '}
                        <code>PNC01.ANHNH9</code>).
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={downloadCaptainTemplate}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-bold text-foreground hover:bg-muted"
                      >
                        <Download className="h-3.5 w-3.5" />
                        {t('captainModal.downloadTemplateBtn')}
                      </button>
                      {capSelectedFile && (
                        <button
                          type="button"
                          id="btnUploadCapFile"
                          disabled={uploading}
                          onClick={() => void uploadCaptainFile()}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-violet-700 disabled:opacity-50"
                        >
                          <Upload className="h-3.5 w-3.5" />
                          {uploading ? t('captainModal.uploadingBtn') : t('captainModal.uploadNowBtn')}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ) : activeTab === 'manual' ? (
                <div id="capTabContent-manual" className="space-y-3">
                  <div className="flex items-center gap-2.5">
                    <input
                      type="text"
                      id="newCapInput"
                      value={newCapInput}
                      onChange={(e) => setNewCapInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') addNewCaptainDraft()
                      }}
                      placeholder={t('captainModal.newCapPlaceholder')}
                      className="h-9 flex-1 rounded-lg border border-border bg-background px-3 text-xs font-semibold focus:border-violet-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={addNewCaptainDraft}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-violet-600 px-4 text-xs font-bold text-white hover:bg-violet-700 whitespace-nowrap"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {t('captainModal.addTeamBtn')}
                    </button>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-[260px_1fr] gap-3.5 min-h-[370px]">
                    {/* Left: Captains List */}
                    <div className="flex flex-col rounded-xl border border-border bg-muted/25 p-3">
                      <div className="mb-2 flex items-center justify-between text-xs font-extrabold text-foreground">
                        <span>{t('captainModal.capListTitle')}</span>
                        <StatusBadge variant="neutral" id="capManualCountBadge">
                          {t('captainModal.teamCountBadge', { count: sortedCaptains.length })}
                        </StatusBadge>
                      </div>
                      <div
                        id="capManualLeftList"
                        className="flex-1 space-y-1.5 overflow-y-auto max-h-[320px]"
                      >
                        {sortedCaptains.length === 0 ? (
                          <div className="py-6 text-center text-xs text-muted-foreground">
                            {t('captainModal.noCapYet1')}
                            <br />
                            {t('captainModal.noCapYet2')}
                          </div>
                        ) : (
                          sortedCaptains.map((cap) => {
                            const isAct = cap === activeCapName
                            const cnt = (capDraftMap[cap] || []).length
                            return (
                              <button
                                key={cap}
                                type="button"
                                onClick={() => {
                                  setActiveCapName(cap)
                                  setCheckedEmps(new Set())
                                }}
                                className={cn(
                                  'flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition-colors',
                                  isAct
                                    ? 'border-violet-600 bg-violet-600 text-white'
                                    : 'border-border bg-card text-foreground hover:bg-muted'
                                )}
                              >
                                <span className="truncate font-bold">{cap}</span>
                                <span
                                  className={cn(
                                    'ml-2 shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold',
                                    isAct
                                      ? 'bg-white/25 text-white'
                                      : 'bg-muted text-muted-foreground'
                                  )}
                                >
                                  {t('captainModal.empShortCount', { count: cnt })}
                                </span>
                              </button>
                            )
                          })
                        )}
                      </div>
                    </div>

                    {/* Right: Active Captain Members + Unassigned */}
                    <div className="flex flex-col rounded-xl border border-border bg-card p-3.5">
                      <div className="mb-2.5 flex items-center justify-between border-b border-border pb-2">
                        <div>
                          <span id="activeCapTitle" className="text-sm font-extrabold text-foreground">
                            {activeCapName
                              ? t('captainModal.activeCapTitle', { name: activeCapName })
                              : t('captainModal.noCapSelected')}
                          </span>
                          {activeCapName && (
                            <span
                              id="activeCapMemberCount"
                              className="ml-2 text-xs text-muted-foreground"
                            >
                              {t('captainModal.memberCountParen', { count: activeMembers.length })}
                            </span>
                          )}
                        </div>
                        {activeCapName && (
                          <button
                            type="button"
                            id="btnDeleteActiveCap"
                            onClick={() => setConfirmDeleteCap(true)}
                            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-bold text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            {t('captainModal.deleteTeamBtn')}
                          </button>
                        )}
                      </div>

                      <div className="mb-1.5 text-xs font-bold text-muted-foreground">
                        {t('captainModal.currentMembersHint')}
                      </div>
                      <div
                        id="activeCapMembersWrap"
                        className="mb-3 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto rounded-lg bg-muted/40 p-2"
                      >
                        {!activeCapName ? (
                          <span className="text-xs text-muted-foreground">
                            {t('captainModal.selectCapLeftHint')}
                          </span>
                        ) : activeMembers.length === 0 ? (
                          <span className="text-xs italic text-muted-foreground">
                            {t('captainModal.noMembersYetHint')}
                          </span>
                        ) : (
                          activeMembers.map((m) => (
                            <span
                              key={m}
                              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-0.5 text-xs font-bold text-foreground"
                            >
                              {m}
                              <button
                                type="button"
                                title={t('captainModal.removeMemberTitle')}
                                onClick={() => removeMemberFromDraft(activeCapName, m)}
                                className="text-red-500 hover:text-red-700"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </span>
                          ))
                        )}
                      </div>

                      <div className="flex flex-1 flex-col border-t border-dashed border-border pt-2.5">
                        <div className="mb-1.5 flex items-center justify-between">
                          <span className="text-xs font-bold text-foreground">
                            {t('captainModal.addMemberHeader')}
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => toggleSelectAllUnassigned(true)}
                              className="text-[11px] font-bold text-primary hover:underline"
                            >
                              {t('captainModal.selectAll')}
                            </button>
                            <button
                              type="button"
                              onClick={() => toggleSelectAllUnassigned(false)}
                              className="text-[11px] font-bold text-muted-foreground hover:underline"
                            >
                              {t('captainModal.deselectAll')}
                            </button>
                          </div>
                        </div>
                        <input
                          type="text"
                          id="searchUnassignedEmpInput"
                          value={empSearch}
                          onChange={(e) => setEmpSearch(e.target.value)}
                          placeholder={t('captainModal.searchEmpPlaceholder')}
                          className="mb-2 h-8 rounded-lg border border-border bg-background px-2.5 text-xs focus:border-primary focus:outline-none"
                        />
                        <div
                          id="unassignedEmpsWrap"
                          className="grid max-h-36 flex-1 grid-cols-[repeat(auto-fill,minmax(135px,1fr))] gap-1.5 overflow-y-auto rounded-lg border border-border p-2 content-start"
                        >
                          {unassignedCandidates.length === 0 ? (
                            <div className="col-span-full py-4 text-center text-xs text-muted-foreground">
                              {t('captainModal.noMatchingEmp')}
                            </div>
                          ) : (
                            unassignedCandidates.map((e) => {
                              const isOther = allAssignedSet.has(e)
                              return (
                                <label
                                  key={e}
                                  className="flex cursor-pointer items-center gap-1.5 rounded border border-border bg-card px-2 py-1 text-[11.5px] hover:bg-muted/40"
                                >
                                  <input
                                    type="checkbox"
                                    checked={checkedEmps.has(e)}
                                    onChange={() => toggleCandidate(e)}
                                    className="cursor-pointer"
                                  />
                                  <span
                                    className={cn(
                                      'truncate font-semibold',
                                      isOther ? 'text-orange-600' : 'text-foreground'
                                    )}
                                  >
                                    {e}
                                  </span>
                                  {isOther && (
                                    <span
                                      className="text-[10px] text-orange-600 shrink-0"
                                      title={t('captainModal.otherTeamTitle')}
                                    >
                                      {t('captainModal.transferTag')}
                                    </span>
                                  )}
                                </label>
                              )
                            })
                          )}
                        </div>
                        <div className="mt-2.5 flex justify-end">
                          <button
                            type="button"
                            onClick={assignCheckedEmpsToActiveCap}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
                          >
                            <UserPlus className="h-3.5 w-3.5" />
                            {t('captainModal.assignSelectedBtn')}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div id="capTabContent-list" className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="rounded-xl border border-blue-200 bg-blue-50/70 dark:border-blue-800 dark:bg-blue-950/25 p-3">
                      <div className="text-[11px] font-bold text-blue-800 dark:text-blue-300">
                        {t('captainModal.statTotalCaps')}
                      </div>
                      <div
                        id="statTotalCaps"
                        className="mt-0.5 text-2xl font-extrabold text-blue-950 dark:text-blue-100 tabular-nums"
                      >
                        {sortedCaptains.length}
                      </div>
                    </div>
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 dark:border-emerald-800 dark:bg-emerald-950/25 p-3">
                      <div className="text-[11px] font-bold text-emerald-800 dark:text-emerald-300">
                        {t('captainModal.statAssignedEmps')}
                      </div>
                      <div
                        id="statTotalMappedEmps"
                        className="mt-0.5 text-2xl font-extrabold text-emerald-950 dark:text-emerald-100 tabular-nums"
                      >
                        {allAssignedSet.size}
                      </div>
                    </div>
                    <div className="rounded-xl border border-orange-200 bg-orange-50/70 dark:border-orange-800 dark:bg-orange-950/25 p-3">
                      <div className="text-[11px] font-bold text-orange-800 dark:text-orange-300">
                        {t('captainModal.statUnassigned')}
                      </div>
                      <div
                        id="statTotalUnassignedEmps"
                        className="mt-0.5 text-2xl font-extrabold text-orange-950 dark:text-orange-100 tabular-nums"
                      >
                        {totalUnassignedCount}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-foreground">
                      {t('captainModal.fullTableTitle')}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={exportCaptainExcel}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-bold text-foreground hover:bg-muted"
                      >
                        <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
                        {t('captainModal.exportExcelBtn')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearAll(true)}
                        className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {t('captainModal.clearAllBtn')}
                      </button>
                    </div>
                  </div>

                  <div
                    id="capFullSummaryTableWrap"
                    className="max-h-64 overflow-y-auto rounded-xl border border-border"
                  >
                    {sortedCaptains.length === 0 ? (
                      <div className="py-8 text-center text-xs text-muted-foreground">
                        {t('captainModal.emptyMapData')}
                      </div>
                    ) : (
                      <table className="w-full border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-border bg-muted/50 text-left">
                            <th className="w-12 px-3 py-2.5 font-bold">{t('captainModal.colStt')}</th>
                            <th className="w-52 px-3 py-2.5 font-bold">{t('captainModal.colCaptain')}</th>
                            <th className="w-20 px-3 py-2.5 text-center font-bold">{t('captainModal.colEmpCount')}</th>
                            <th className="px-3 py-2.5 font-bold">
                              {t('captainModal.colEmpList')}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {sortedCaptains.map((cap, idx) => {
                            const emps = capDraftMap[cap] || []
                            return (
                              <tr key={cap} className="hover:bg-muted/30">
                                <td className="px-3 py-2 font-semibold text-muted-foreground tabular-nums">
                                  {idx + 1}
                                </td>
                                <td className="px-3 py-2 font-bold text-foreground">
                                  <UserCheck className="mr-1.5 inline h-3.5 w-3.5 text-violet-600" />
                                  {cap}
                                </td>
                                <td className="px-3 py-2 text-center">
                                  <StatusBadge variant="neutral">{emps.length}</StatusBadge>
                                </td>
                                <td className="px-3 py-2">
                                  {emps.length > 0 ? (
                                    <div className="flex flex-wrap gap-1">
                                      {emps.map((e) => (
                                        <span
                                          key={e}
                                          className="rounded border border-border bg-muted/50 px-1.5 py-0.5 text-[11px] font-semibold text-foreground"
                                        >
                                          {e}
                                        </span>
                                      ))}
                                    </div>
                                  ) : (
                                    <span className="italic text-muted-foreground">
                                      {t('captainModal.noMembersInline')}
                                    </span>
                                  )}
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <ShieldCheck className="h-4 w-4 text-emerald-600" />
                {t('captainModal.footerNote')}
              </div>
              <div className="flex items-center gap-2">
                <DialogPrimitive.Close className="rounded-lg border border-border bg-background px-4 py-1.5 text-xs font-bold text-foreground hover:bg-muted">
                  {t('common.close')}
                </DialogPrimitive.Close>
                <button
                  type="button"
                  id="btnSaveCapModal"
                  disabled={saving}
                  onClick={() => void saveCaptainMapping()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-4 py-1.5 text-xs font-bold text-white hover:bg-violet-700 disabled:opacity-50"
                >
                  <Check className="h-3.5 w-3.5" />
                  {saving ? t('captainModal.savingBtn') : t('captainModal.saveApplyBtn')}
                </button>
              </div>
            </div>
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>

      <ConfirmDialog
        open={confirmDeleteCap}
        onOpenChange={setConfirmDeleteCap}
        title={t('captainModal.confirmDeleteCapTitle', { name: activeCapName || '' })}
        description={t('captainModal.confirmDeleteCapDesc')}
        confirmLabel={t('captainModal.confirmDeleteCapBtn')}
        destructive
        onConfirm={deleteActiveCaptainDraft}
      />

      <ConfirmDialog
        open={confirmClearAll}
        onOpenChange={setConfirmClearAll}
        title={t('captainModal.confirmClearAllTitle')}
        description={t('captainModal.confirmClearAllDesc')}
        confirmLabel={t('captainModal.clearAllBtn')}
        destructive
        onConfirm={clearAllCaptainsDraft}
      />
    </>
  )
}
