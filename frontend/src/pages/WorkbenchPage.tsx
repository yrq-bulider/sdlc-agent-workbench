import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { api } from '../api'
import type { CompletionPlan, ProjectDetail, StageDetail, StageKey } from '../types'
import { STAGE_ORDER, STAGE_STATUS_LABELS } from '../types'
import Sidebar from '../components/Sidebar'
import StageDetailPanel from '../components/StageDetailPanel'
import AutopilotBar from '../components/AutopilotBar'
import InterventionInbox from '../components/InterventionInbox'
import ChangeRequestPanel from '../components/ChangeRequestPanel'
import { Badge, ErrorBox, Spinner, StageStatusBadge, formatTime, useToast } from '../components/ui'

/* ---------- 左列：阶段看板 ---------- */

function StageBoard({ detail, plan, selected, onSelect }: {
  detail: ProjectDetail
  plan: CompletionPlan | null
  selected: StageKey
  onSelect: (key: StageKey) => void
}) {
  const stages = [...detail.stages].sort((a, b) => a.order - b.order)
  return (
    <div className="stage-list">
      {stages.map((stage) => {
        const planStage = plan?.stages.find((s) => s.stageKey === stage.key)
        const sub = planStage
          ? planStage.action === 'infer'
            ? '反推 · 需人工确认'
            : planStage.action === 'reuse'
              ? '复用'
              : planStage.action === 'blocked'
                ? '阻塞'
                : ''
          : ''
        return (
          <button
            key={stage.key}
            className={`stage-item ${selected === stage.key ? 'active' : ''}`}
            onClick={() => onSelect(stage.key)}
          >
            <span className="order-num">{stage.order + 1}</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="stage-name">{stage.title}</div>
              {(sub || planStage?.inferredPending) && (
                <div className="stage-sub">
                  {planStage?.inferredPending ? '反推待确认' : sub}
                </div>
              )}
            </div>
            <StageStatusBadge status={stage.status} />
          </button>
        )
      })}
    </div>
  )
}

/* ---------- 工作台主界面 ---------- */

type SidebarTab = 'dialogue' | 'negotiation' | 'arbitration' | 'trace' | 'code' | 'runs'

const SIDEBAR_TABS: SidebarTab[] = ['dialogue', 'negotiation', 'arbitration', 'trace', 'code', 'runs']

function parseTab(value: string | null): SidebarTab {
  return value && (SIDEBAR_TABS as string[]).includes(value) ? (value as SidebarTab) : 'dialogue'
}

function parseStage(value: string | null): StageKey {
  return value && (STAGE_ORDER as string[]).includes(value) ? (value as StageKey) : 'initiation'
}

export default function WorkbenchPage() {
  const { id = '' } = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const [detail, setDetail] = useState<ProjectDetail | null>(null)
  const [plan, setPlan] = useState<CompletionPlan | null>(null)
  const [stageKey, setStageKeyState] = useState<StageKey>(() => parseStage(searchParams.get('stage')))
  const [stageDetail, setStageDetail] = useState<StageDetail | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [tab, setTabState] = useState<SidebarTab>(() => parseTab(searchParams.get('tab')))
  const [exporting, setExporting] = useState(false)
  const toast = useToast()

  // Tab / 阶段同步到 URL，便于刷新保持、深链分享
  const setTab = useCallback((next: SidebarTab) => {
    setTabState(next)
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev)
      if (next === 'dialogue') params.delete('tab')
      else params.set('tab', next)
      return params
    }, { replace: true })
  }, [setSearchParams])

  const setStageKey = useCallback((next: StageKey) => {
    setStageKeyState(next)
    setStageDetail(null)
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev)
      if (next === 'initiation') params.delete('stage')
      else params.set('stage', next)
      return params
    }, { replace: true })
  }, [setSearchParams])

  // 请求序号：切换项目/阶段后，先发出的请求可能后返回，不能让它把新数据盖掉
  const loadSeq = useRef({ project: 0, stage: 0 })

  const loadProject = useCallback(() => {
    const seq = ++loadSeq.current.project
    api.getProject(id)
      .then((next) => { if (seq === loadSeq.current.project) setDetail(next) })
      .catch((e) => { if (seq === loadSeq.current.project) setError(e) })
    api.getPlan(id)
      .then((next) => { if (seq === loadSeq.current.project) setPlan(next) })
      .catch(() => { if (seq === loadSeq.current.project) setPlan(null) })
  }, [id])

  const loadStage = useCallback((key: StageKey) => {
    const seq = ++loadSeq.current.stage
    api.getStageDetail(id, key)
      .then((next) => { if (seq === loadSeq.current.stage) setStageDetail(next) })
      .catch((e) => { if (seq === loadSeq.current.stage) setError(e) })
  }, [id])

  // 切换项目先清空旧数据，避免新项目加载完成前看到上一个项目的内容
  useEffect(() => {
    setDetail(null)
    setStageDetail(null)
    setPlan(null)
    setError(null)
  }, [id])

  useEffect(loadProject, [loadProject])
  useEffect(() => { loadStage(stageKey) }, [loadStage, stageKey])

  const refresh = useCallback(() => {
    loadProject()
    loadStage(stageKey)
  }, [loadProject, loadStage, stageKey])

  // 自动作业 blocked 时按原因引导用户去对应位置
  const goAction = (hint: string) => {
    if (hint.includes('协商')) setTab('negotiation')
    else if (hint.includes('仲裁') || hint.includes('升级')) setTab('arbitration')
    else if (hint.includes('反推')) toast('请在左列选择带「反推待确认」的阶段，点「确认反推产物」')
    else if (hint.includes('评审')) toast('请查看中间面板的评审问题列表，处理高危问题')
    else toast(hint)
  }

  const exportMarkdown = async () => {
    setExporting(true)
    try {
      const markdown = await api.exportMarkdown(id)
      const blob = new Blob([markdown], { type: 'text/markdown' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${detail?.project.name ?? 'project'}.md`
      a.click()
      URL.revokeObjectURL(url)
      toast('Markdown 已导出')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true)
    } finally {
      setExporting(false)
    }
  }

  if (error && !detail) {
    return (
      <div className="page">
        <ErrorBox error={error} />
        <Link to="/">返回项目列表</Link>
      </div>
    )
  }

  if (!detail) {
    return <div style={{ display: 'flex', justifyContent: 'center', padding: 80 }}><Spinner /></div>
  }

  const stages = detail.stages
  const approvedCount = stages.filter((s) => s.status === 'approved').length
  const percent = stages.length === 0 ? 0 : Math.round((approvedCount / stages.length) * 100)

  return (
    <div>
      {/* 项目简报条 */}
      <div className="briefbar">
        <Link to="/" style={{ fontSize: 12 }}>← 项目列表</Link>
        <div style={{ flex: 1, minWidth: 0 }}>
          <strong>{detail.project.name}</strong>
          <span className="brief-sub">{detail.project.oneLiner}</span>
          {detail.project.entryMode === 'anchor' && detail.project.anchorStage && (
            <Badge color="purple">锚点：{detail.project.anchorStage}</Badge>
          )}
        </div>
        <div className="briefbar-actions">
          <div className="progress-track" style={{ width: 120 }}>
            <div className="progress-fill" style={{ width: `${percent}%` }} />
          </div>
          <span className="brief-percent" style={{ fontSize: 12, color: 'var(--text-3)' }}>{percent}%</span>
          <button className="btn sm" disabled={exporting} onClick={() => void exportMarkdown()}>
            {exporting ? '导出中…' : '导出 Markdown'}
          </button>
        </div>
      </div>

      <div className="workbench">
        {/* 左列 */}
        <div className="wb-col">
          <StageBoard detail={detail} plan={plan} selected={stageKey} onSelect={setStageKey} />
          {plan && plan.notes.length > 0 && (
            <div className="panel" style={{ fontSize: 12, color: 'var(--text-2)' }}>
              <div className="section-title">补齐计划</div>
              {plan.blockers.map((b, i) => <div key={i} style={{ color: 'var(--red)' }}>· {b}</div>)}
              {plan.notes.map((n, i) => <div key={i}>· {n}</div>)}
            </div>
          )}
          <ChangeRequestPanel projectId={id} onChanged={refresh} />
        </div>

        {/* 中列 */}
        <div className="wb-col">
          <AutopilotBar projectId={id} onChanged={refresh} onGoAction={goAction} />
          <InterventionInbox projectId={id} onChanged={refresh} />
          {stageDetail ? (
          <StageDetailPanel
            projectId={id}
            detail={stageDetail}
            onRefresh={refresh}
            onNavigateStage={(key) => setStageKey(key as StageKey)}
          />
          ) : (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 40 }}><Spinner /></div>
          )}
        </div>

        {/* 右列 */}
        <div className="wb-col">
          <Sidebar
            projectId={id}
            detail={stageDetail}
            onChanged={refresh}
            activeTab={tab}
            onTabChange={setTab}
          />
        </div>
      </div>

      {/* 底部状态行 */}
      <div style={{ padding: '0 20px 12px', fontSize: 11.5, color: 'var(--text-3)' }}>
        阶段状态：{stages.map((s) => `${s.title}=${STAGE_STATUS_LABELS[s.status]}`).join(' · ')} ·
        更新于 {formatTime(detail.project.updatedAt)}
      </div>
    </div>
  )
}
