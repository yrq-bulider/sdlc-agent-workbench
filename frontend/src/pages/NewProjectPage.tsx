import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../api'
import type { StageKey } from '../types'
import { STAGE_ORDER, STAGE_TITLES } from '../types'
import { ErrorBox, useToast } from '../components/ui'

export default function NewProjectPage() {
  const [name, setName] = useState('')
  const [oneLiner, setOneLiner] = useState('')
  const [goals, setGoals] = useState('')
  const [mode, setMode] = useState<'scratch' | 'anchor'>('scratch')
  const [anchorStage, setAnchorStage] = useState<StageKey>('design')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const toast = useToast()
  const navigate = useNavigate()

  const submit = async () => {
    if (!name.trim()) {
      toast('请填写项目名称', true)
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const detail = await api.createProject({
        name: name.trim(),
        oneLiner: oneLiner.trim(),
        goals: goals.split('\n').map((g) => g.trim()).filter(Boolean),
        ...(mode === 'anchor' ? { anchorStage } : {}),
      })
      toast('项目已创建')
      navigate(`/projects/${detail.project.id}`)
    } catch (e) {
      setError(e)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="form-page">
      <div className="card form-card">
        <h1 style={{ margin: '0 0 20px', fontSize: 20 }}>新建项目</h1>

        <div className="form-row">
          <label>项目名称 *</label>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例：校园二手交易平台" />
        </div>

        <div className="form-row">
          <label>一句话描述</label>
          <input value={oneLiner} onChange={(e) => setOneLiner(e.target.value)} placeholder="这个项目是做什么的" />
        </div>

        <div className="form-row">
          <label>目标（每行一条，可选）</label>
          <textarea rows={3} value={goals} onChange={(e) => setGoals(e.target.value)} placeholder="例：&#10;支持发布与浏览二手商品&#10;支持站内沟通" />
        </div>

        <div className="form-row">
          <label>切入点</label>
          <div className="anchor-options">
            <div
              className={mode === 'scratch' ? 'anchor-option selected' : 'anchor-option'}
              onClick={() => setMode('scratch')}
            >
              <div className="title">顺序模式</div>
              <div className="desc">从立项开始，六个阶段依次推进</div>
            </div>
            <div
              className={mode === 'anchor' ? 'anchor-option selected' : 'anchor-option'}
              onClick={() => setMode('anchor')}
            >
              <div className="title">锚点模式</div>
              <div className="desc">只做某一个阶段，系统反推上游、补齐下游（反推产物需人工确认）</div>
            </div>
          </div>
        </div>

        {mode === 'anchor' && (
          <div className="form-row">
            <label>锚点阶段</label>
            <select value={anchorStage} onChange={(e) => setAnchorStage(e.target.value as StageKey)}>
              {STAGE_ORDER.map((key) => (
                <option key={key} value={key}>{STAGE_TITLES[key]}</option>
              ))}
            </select>
            <div className="hint">系统会以「{STAGE_TITLES[anchorStage]}」为锚点，上游产物由下游反推并标记为「待确认」。</div>
          </div>
        )}

        <ErrorBox error={error} />

        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
          <button className="btn" onClick={() => navigate('/')}>取消</button>
          <button className="btn primary" disabled={submitting} onClick={() => void submit()}>
            {submitting ? '创建中…' : '创建项目'}
          </button>
        </div>
      </div>
    </div>
  )
}
