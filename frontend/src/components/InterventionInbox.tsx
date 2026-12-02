import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Intervention, StageKey } from '../types'
import { STAGE_ORDER, STAGE_TITLES } from '../types'
import { Badge, Modal, errorText, formatTime, useToast } from './ui'

const KIND_LABELS: Record<string, string> = {
  directive: '指令',
  add_constraint: '加约束',
  force_skip: '强制跳过',
}

const STATUS_COLOR: Record<string, string> = {
  pending: 'orange',
  applied: 'green',
  rejected: 'red',
}

function describe(intervention: Intervention): string {
  if (intervention.kind === 'directive') return String(intervention.payload.text ?? '')
  if (intervention.kind === 'add_constraint') {
    return `${intervention.payload.key} = ${intervention.payload.value}`
  }
  return `跳过阶段：${STAGE_TITLES[intervention.payload.stageKey as StageKey] ?? String(intervention.payload.stageKey)}`
}

export default function InterventionInbox({ projectId, onChanged }: {
  projectId: string
  onChanged: () => void
}) {
  const [items, setItems] = useState<Intervention[]>([])
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<'directive' | 'add_constraint' | 'force_skip'>('directive')
  const [text, setText] = useState('')
  const [key, setKey] = useState('')
  const [value, setValue] = useState('')
  const [stageKey, setStageKey] = useState<StageKey>('test')
  const toast = useToast()

  const load = () => {
    api.listInterventions(projectId).then((res) => setItems(res.items)).catch(() => {})
  }
  useEffect(load, [projectId])

  const pendingCount = items.filter((i) => i.status === 'pending').length

  const submit = async () => {
    try {
      const body =
        kind === 'directive'
          ? { kind, text: text.trim() } as const
          : kind === 'add_constraint'
            ? { kind, key: key.trim(), value: value.trim() } as const
            : { kind, stageKey } as const
      await api.createIntervention(projectId, body)
      toast('干预已投递，将在下一个阶段边界生效')
      setOpen(false)
      setText('')
      load()
      onChanged()
    } catch (e) {
      toast(errorText(e), true)
    }
  }

  const valid =
    (kind === 'directive' && text.trim().length > 0) ||
    (kind === 'add_constraint' && key.trim().length > 0) ||
    kind === 'force_skip'

  return (
    <div className="panel">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <strong style={{ fontSize: 14 }}>干预邮箱</strong>
        {pendingCount > 0 && <Badge color="orange">{pendingCount} 条待生效</Badge>}
        <button className="btn sm" style={{ marginLeft: 'auto' }} onClick={() => setOpen(true)}>
          投递干预
        </button>
      </div>

      {items.length > 0 && (
        <div style={{ marginTop: 8, maxHeight: 120, overflowY: 'auto' }}>
          {items.slice(0, 8).map((i) => (
            <div key={i.id} className="intervention-row">
              <Badge color={STATUS_COLOR[i.status]}>{i.status === 'pending' ? '待生效' : i.status === 'applied' ? '已生效' : '已拒绝'}</Badge>
              <span style={{ flex: 1 }}>{KIND_LABELS[i.kind]}：{describe(i)}</span>
              <span style={{ color: 'var(--text-3)', fontSize: 11 }}>{formatTime(i.createdAt)}</span>
            </div>
          ))}
        </div>
      )}

      {open && (
        <Modal title="投递干预（在下一个阶段边界生效）" onClose={() => setOpen(false)}>
          <div className="form-row">
            <label>类型</label>
            <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
              <option value="directive">指令 — 注入一条自然语言指令</option>
              <option value="add_constraint">加约束 — 写入项目约束表</option>
              <option value="force_skip">强制跳过 — 指定阶段不再执行</option>
            </select>
          </div>

          {kind === 'directive' && (
            <div className="form-row">
              <label>指令内容</label>
              <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="例：所有产物用更简洁的语言重写" />
            </div>
          )}
          {kind === 'add_constraint' && (
            <>
              <div className="form-row">
                <label>约束键</label>
                <input value={key} onChange={(e) => setKey(e.target.value)} placeholder="例：数据库" />
              </div>
              <div className="form-row">
                <label>约束值</label>
                <input value={value} onChange={(e) => setValue(e.target.value)} placeholder="例：SQLite" />
              </div>
            </>
          )}
          {kind === 'force_skip' && (
            <div className="form-row">
              <label>跳过阶段</label>
              <select value={stageKey} onChange={(e) => setStageKey(e.target.value as StageKey)}>
                {STAGE_ORDER.map((k) => (
                  <option key={k} value={k}>{STAGE_TITLES[k]}</option>
                ))}
              </select>
            </div>
          )}

          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => setOpen(false)}>取消</button>
            <button className="btn primary" disabled={!valid} onClick={() => void submit()}>投递</button>
          </div>
        </Modal>
      )}
    </div>
  )
}
