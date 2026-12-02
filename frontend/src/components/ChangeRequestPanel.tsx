import { useEffect, useState } from 'react'
import { api } from '../api'
import type { ChangeRequest } from '../types'
import { STAGE_TITLES } from '../types'
import { Badge, errorText, formatTime, useToast } from './ui'

/**
 * 变更请求：软件工程里需求变更是常态。
 * 提变更 → 系统算影响面（哪些需求/设计/测试/阶段会受影响）→ 应用后下游产物置为过期。
 */

const STATUS_META: Record<string, { color: string; label: string }> = {
  analyzed: { color: 'grey', label: '已分析' },
  proposed: { color: 'blue', label: '待应答' },
  answered: { color: 'orange', label: '草案待确认' },
  applied: { color: 'green', label: '已应用' },
  rejected: { color: 'red', label: '已拒绝' },
  cancelled: { color: 'grey', label: '已取消' },
}

export default function ChangeRequestPanel({
  projectId,
  onChanged,
}: {
  projectId: string
  onChanged: () => void
}) {
  const [items, setItems] = useState<ChangeRequest[] | null>(null)
  const [open, setOpen] = useState(false)
  const [description, setDescription] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const toast = useToast()

  const load = () => {
    api
      .listChangeRequests(projectId)
      .then((res) => setItems(res.items))
      .catch(() => setItems([]))
  }
  useEffect(load, [projectId])

  const submit = async () => {
    if (!description.trim()) return
    setBusy('create')
    try {
      await api.createChangeRequest(projectId, description.trim(), reason.trim() || undefined)
      toast('变更已提出，影响面已分析')
      setDescription('')
      setReason('')
      setOpen(false)
      load()
      onChanged()
    } catch (e) {
      toast(errorText(e), true)
    } finally {
      setBusy(null)
    }
  }

  const apply = async (change: ChangeRequest) => {
    if (!window.confirm('应用变更会把受影响的下游产物标记为过期（stale），确认？')) return
    setBusy(change.id)
    try {
      await api.applyChangeRequest(change.id)
      toast('变更已应用，下游产物已标记过期')
      load()
      onChanged()
    } catch (e) {
      toast(errorText(e), true)
    } finally {
      setBusy(null)
    }
  }

  const pending = (items ?? []).filter((item) => item.status === 'analyzed')

  return (
    <div className="panel">
      <div className="panel-head">
        <h3 className="section-title" style={{ margin: 0 }}>
          变更请求{pending.length > 0 && <Badge color="orange">{pending.length} 待应用</Badge>}
        </h3>
        <button className="btn sm ghost" onClick={() => setOpen(!open)}>
          {open ? '收起' : '+ 提变更'}
        </button>
      </div>

      {open && (
        <div style={{ marginBottom: 10 }}>
          <div className="form-row" style={{ marginBottom: 10 }}>
            <label>变更内容</label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="例：订单需要支持部分退款，退款金额可小于订单总额"
            />
          </div>
          <div className="form-row" style={{ marginBottom: 10 }}>
            <label>变更原因（可选）</label>
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="例：老师评审时要求补充异常流程"
            />
          </div>
          <button
            className="btn sm primary"
            disabled={busy !== null || !description.trim()}
            onClick={() => void submit()}
          >
            {busy === 'create' ? '分析中…' : '提交并分析影响'}
          </button>
        </div>
      )}

      {items && items.length === 0 && !open && (
        <div style={{ fontSize: 12, color: 'var(--text-3)' }}>还没有变更。需求变化时从这里提，系统会算出影响面。</div>
      )}

      {(items ?? []).slice(-3).reverse().map((change) => {
        const meta = STATUS_META[change.status] ?? { color: 'grey', label: change.status }
        return (
          <div key={change.id} className="intervention-row" style={{ alignItems: 'flex-start' }}>
            {/* 左列只有 200 多像素：描述必须独占一行，否则中文会被压成竖排 */}
            <div style={{ flex: '1 1 100%', minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 12.5 }}>{change.description}</div>
              <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 2 }}>
                {formatTime(change.createdAt)}
                {change.impact && change.impact.stages.length > 0 && (
                  <>
                    {' · 影响 '}
                    {change.impact.stages
                      .map((stage) => STAGE_TITLES[stage] ?? stage)
                      .join('、')}
                  </>
                )}
              </div>
            </div>
            <Badge color={meta.color}>{meta.label}</Badge>
            {change.status === 'analyzed' && (
              <button
                className="btn sm"
                disabled={busy !== null}
                onClick={() => void apply(change)}
              >
                应用
              </button>
            )}
          </div>
        )
      })}
    </div>
  )
}
