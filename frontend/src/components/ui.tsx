import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import type { StageStatus } from '../types'
import { STAGE_STATUS_LABELS } from '../types'
import { ApiRequestError } from '../api'

/* ---------- Toast ---------- */

interface ToastItem {
  id: number
  text: string
  error: boolean
}

const ToastCtx = createContext<(text: string, error?: boolean) => void>(() => {})

let toastSeq = 0

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([])

  const push = useCallback((text: string, error = false) => {
    const id = ++toastSeq
    setToasts((prev) => [...prev, { id, text, error }])
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, error ? 6000 : 3500)
  }, [])

  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toast-wrap">
        {toasts.map((t) => (
          <div key={t.id} className={t.error ? 'toast error' : 'toast'}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  )
}

export function useToast() {
  return useContext(ToastCtx)
}

/** 统一错误展示：优先用后端 message（中文人话） */
export function errorText(error: unknown): string {
  if (error instanceof ApiRequestError) {
    return `[${error.code}] ${error.message}`
  }
  if (error instanceof Error) return error.message
  return String(error)
}

/* ---------- 基础组件 ---------- */

export function Spinner() {
  return <span className="spinner" aria-label="加载中" />
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null
  if (error instanceof ApiRequestError) {
    return (
      <div className="error-box">
        <span className="code">{error.code}</span>
        {error.message}
      </div>
    )
  }
  return <div className="error-box">{errorText(error)}</div>
}

export function EmptyState({ icon, text }: { icon: string; text: string }) {
  return (
    <div className="empty-state">
      <div className="icon">{icon}</div>
      <div>{text}</div>
    </div>
  )
}

const STATUS_COLOR: Record<StageStatus, string> = {
  not_started: 'grey',
  ready: 'blue',
  running: 'blue',
  awaiting_answers: 'orange',
  awaiting_approval: 'purple',
  approved: 'green',
  stale: 'orange',
  failed: 'red',
}

export function StageStatusBadge({ status }: { status: StageStatus }) {
  return <span className={`badge ${STATUS_COLOR[status]}`}>{STAGE_STATUS_LABELS[status]}</span>
}

export function Badge({ color, children }: { color: string; children: ReactNode }) {
  return <span className={`badge ${color}`}>{children}</span>
}

export function formatTime(iso: string | null): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString('zh-CN', { hour12: false })
  } catch {
    return iso
  }
}

export function Modal({ title, onClose, children }: {
  title: string
  onClose: () => void
  children: ReactNode
}) {
  // Esc 关闭：弹窗里经常要输入长文本，用鼠标点遮罩容易误触丢内容
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <h3>{title}</h3>
        {children}
      </div>
    </div>
  )
}
