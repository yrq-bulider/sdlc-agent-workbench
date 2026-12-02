import { useState } from 'react'
import { api, ApiRequestError } from '../api'
import type { ArtifactDetail, Question, ReviewIssue, StageDetail } from '../types'
import { STAGE_TITLES } from '../types'
import BlockRenderer from './BlockRenderer'
import MaterialPanel from './MaterialPanel'
import { Badge, Modal, Spinner, StageStatusBadge, errorText, formatTime, useToast } from './ui'

/* ---------- 评审问题面板（high 置顶） ---------- */

function ReviewPanel({ reviews }: { reviews: ReviewIssue[] }) {
  const sorted = [...reviews].sort((a, b) => {
    const rank = (s: string) => (s === 'high' ? 0 : s === 'medium' ? 1 : 2)
    if (a.resolved !== b.resolved) return a.resolved ? 1 : -1
    return rank(a.severity) - rank(b.severity)
  })
  if (sorted.length === 0) return null
  const highOpen = sorted.filter((r) => r.severity === 'high' && !r.resolved).length

  return (
    <div className="panel">
      <h3 className="section-title">
        评审问题（{sorted.length}）
        {highOpen > 0 && <Badge color="red">{highOpen} 个高危未解决</Badge>}
      </h3>
      {sorted.map((issue) => (
        <div key={issue.id} className={`review-item ${issue.severity} ${issue.resolved ? 'resolved' : ''}`}>
          <div style={{ flex: 1 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <Badge color={issue.severity === 'high' ? 'red' : issue.severity === 'medium' ? 'orange' : 'grey'}>
                {issue.severity}
              </Badge>
              <span>{issue.message}</span>
              {issue.resolved && <Badge color="green">已解决</Badge>}
            </div>
            {issue.location && <div className="loc">位置：{issue.location}</div>}
            {issue.suggestion && <div className="suggestion">建议：{issue.suggestion}</div>}
          </div>
        </div>
      ))}
    </div>
  )
}

/* ---------- 问题面板 ---------- */

function QuestionCard({ question, onAnswered }: { question: Question; onAnswered: () => void }) {
  const [answer, setAnswer] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const toast = useToast()

  const submit = async (text: string) => {
    setSubmitting(true)
    try {
      await api.answerQuestion(question.id, text)
      toast('答案已提交，重新运行阶段后生效')
      onAnswered()
    } catch (e) {
      toast(errorText(e), true)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className={`question-card ${question.blocking && question.status === 'open' ? 'blocking' : ''}`}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
        <div style={{ flex: 1 }}>
          <div className="q-code">{question.code}{question.blocking ? ' · 阻塞' : ''}</div>
          <div style={{ fontWeight: 600, marginTop: 2 }}>{question.text}</div>
          {question.why && <div className="q-why">原因：{question.why}</div>}
        </div>
        <Badge color={question.status === 'answered' ? 'green' : question.blocking ? 'orange' : 'grey'}>
          {question.status === 'answered' ? '已回答' : question.status === 'deferred' ? '已搁置' : '待回答'}
        </Badge>
      </div>

      {question.status === 'answered' && question.answer && (
        <div className="notice-box" style={{ margin: '8px 0 0' }}>回答：{question.answer}</div>
      )}

      {question.status === 'open' && (
        <>
          {question.options.length > 0 && (
            <div className="option-chips">
              {question.options.map((opt) => (
                <button key={opt} className="option-chip" onClick={() => setAnswer(opt)}>{opt}</button>
              ))}
            </div>
          )}
          <div className="q-input-row">
            <input
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              placeholder="输入答案…"
              onKeyDown={(e) => { if (e.key === 'Enter' && answer.trim()) void submit(answer.trim()) }}
            />
            <button className="btn sm primary" disabled={submitting || !answer.trim()} onClick={() => void submit(answer.trim())}>
              回答
            </button>
            {question.defaultAnswer && (
              <button
                className="btn sm"
                disabled={submitting}
                title={`默认答案：${question.defaultAnswer}`}
                onClick={() => void submit(question.defaultAnswer as string)}
              >
                用默认答案
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function QuestionsPanel({ questions, onAnswered }: { questions: Question[]; onAnswered: () => void }) {
  if (questions.length === 0) return null
  const open = questions.filter((q) => q.status === 'open')
  const answered = questions.filter((q) => q.status !== 'open')
  return (
    <div className="panel">
      <h3 className="section-title">
        待回答问题（{open.length}）
        {open.some((q) => q.blocking) && <Badge color="orange">含阻塞问题</Badge>}
      </h3>
      {[...open, ...answered].map((q) => (
        <QuestionCard key={q.id} question={q} onAnswered={onAnswered} />
      ))}
      {open.length > 0 && (
        <div className="notice-box warn" style={{ margin: 0 }}>
          答完阻塞问题后需要重新「运行阶段」，答案才会进入生成上下文。
        </div>
      )}
    </div>
  )
}

/* ---------- 产物 ---------- */

function ArtifactView({ artifact }: { artifact: ArtifactDetail }) {
  const version = artifact.currentVersion
  return (
    <div className="panel">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 15 }}>{artifact.title}</strong>
        <Badge color={artifact.status === 'approved' ? 'green' : 'grey'}>
          {artifact.status === 'approved' ? '已批准' : '草稿'}
        </Badge>
        {artifact.inferred && (
          artifact.inferredConfirmedAt
            ? <Badge color="cyan">反推产物 · 已确认</Badge>
            : <Badge color="orange">反推产物 · 待人工确认</Badge>
        )}
        {version && (
          <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-3)' }}>
            v{version.version} · {version.author === 'agent' ? 'Agent' : '人工'} · {formatTime(version.createdAt)}
          </span>
        )}
      </div>
      {version ? (
        <BlockRenderer blocks={version.blocks} diagrams={version.diagrams} />
      ) : (
        <div style={{ color: 'var(--text-3)' }}>暂无内容版本</div>
      )}
    </div>
  )
}

/* ---------- 操作区：门禁规则照契约 8.2 ---------- */

export interface StageActionsProps {
  projectId: string
  detail: StageDetail
  onRefresh: () => void
  onNavigateStage: (stage: string) => void
}

function ActionBar({ projectId, detail, onRefresh }: StageActionsProps) {
  const [busy, setBusy] = useState<string | null>(null)
  const [instructionOpen, setInstructionOpen] = useState(false)
  const [instruction, setInstruction] = useState('')
  const [reviewMode, setReviewMode] = useState<'off' | 'record' | 'full'>('record')
  const toast = useToast()

  const { stage, canRun, missingUpstream, pendingInferredCount, openNegotiations, reviews } = detail
  const highOpen = reviews.filter((r) => r.severity === 'high' && !r.resolved)
  const blockingOpen = detail.openBlockingQuestions.length

  // 不能运行的原因要具体：上游未批准 / 阻塞问题未答 / 正在运行，三种说法不一样
  const runDisabledReason = (() => {
    if (stage.status === 'running') return '运行中，请等待当前运行结束'
    if (missingUpstream.length > 0) {
      return `上游未批准：${missingUpstream.map((k) => STAGE_TITLES[k as keyof typeof STAGE_TITLES] ?? k).join('、')}`
    }
    if (blockingOpen > 0) return `有 ${blockingOpen} 个阻塞问题待回答，回答后才能运行`
    if (!canRun) return '当前状态不可运行'
    return null
  })()

  const approveDisabledReasons: string[] = []
  if (stage.status !== 'awaiting_approval') approveDisabledReasons.push('当前状态不可批准')
  if (pendingInferredCount > 0) approveDisabledReasons.push('先确认反推产物')
  if (highOpen.length > 0) approveDisabledReasons.push(`先处理 ${highOpen.length} 个高危评审问题`)
  if (openNegotiations > 0) approveDisabledReasons.push(`先闭环 ${openNegotiations} 条协商`)

  const doRun = async (body?: { instruction?: string; reviewMode?: string }) => {
    setBusy('run')
    try {
      await api.runStage(projectId, stage.key, body)
      toast('阶段运行完成')
      onRefresh()
    } catch (e) {
      toast(errorText(e), true)
      onRefresh()
    } finally {
      setBusy(null)
      setInstructionOpen(false)
    }
  }

  const doApprove = async () => {
    setBusy('approve')
    try {
      await api.approveStage(projectId, stage.key)
      toast('阶段已批准')
      onRefresh()
    } catch (e) {
      if (e instanceof ApiRequestError) {
        toast(`[${e.code}] ${e.message}`, true)
      } else {
        toast(errorText(e), true)
      }
    } finally {
      setBusy(null)
    }
  }

  const doConfirmInferred = async () => {
    setBusy('confirm')
    try {
      const res = await api.confirmInferred(projectId, stage.key)
      toast(`已确认 ${res.artifacts.length} 个反推产物`)
      onRefresh()
    } catch (e) {
      toast(errorText(e), true)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="panel">
      <div className="action-bar">
        <button
          className="btn primary"
          disabled={runDisabledReason !== null || busy !== null}
          title={runDisabledReason ?? (stage.status === 'approved' ? '重新运行会使下游产物过期（stale）' : '运行本阶段')}
          onClick={() => setInstructionOpen(true)}
        >
          {busy === 'run' ? '运行中…' : stage.status === 'approved' || stage.status === 'stale' || stage.status === 'failed' ? '重新运行' : '运行阶段'}
        </button>

        <button
          className="btn"
          disabled={approveDisabledReasons.length > 0 || busy !== null}
          title={approveDisabledReasons.join('；') || '批准本阶段产物（批准后可作为下游依据）'}
          onClick={() => void doApprove()}
        >
          {busy === 'approve' ? '批准中…' : '批准阶段'}
        </button>

        {(pendingInferredCount > 0 || detail.reverseInference) && (
          <button
            className="btn"
            disabled={pendingInferredCount === 0 || busy !== null}
            title="确认由下游反推得到的产物"
            onClick={() => void doConfirmInferred()}
          >
            {busy === 'confirm' ? '确认中…' : `确认反推产物（${pendingInferredCount}）`}
          </button>
        )}

        {busy === 'run' && <Spinner />}
      </div>

      {runDisabledReason && (
        <div className="notice-box warn" style={{ marginBottom: 0 }}>无法运行：{runDisabledReason}</div>
      )}
      {approveDisabledReasons.length > 0 && stage.status === 'awaiting_approval' && (
        <div className="notice-box warn" style={{ marginBottom: 0 }}>暂不能批准：{approveDisabledReasons.join('；')}</div>
      )}
      {blockingOpen > 0 && (
        <div className="notice-box warn" style={{ marginBottom: 0 }}>
          有 {blockingOpen} 个阻塞问题待回答，回答后需重新运行。
        </div>
      )}
      {detail.latestRun?.error && (
        <div className="error-box" style={{ marginBottom: 0 }}>上次运行失败：{detail.latestRun.error}</div>
      )}

      {instructionOpen && (
        <Modal title="运行阶段" onClose={() => setInstructionOpen(false)}>
          <div className="form-row">
            <label>补充指令（可选，作为本轮人工补充注入生成上下文）</label>
            <textarea rows={3} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="例：重点关注移动端体验" />
          </div>
          <div className="form-row">
            <label>评审模式</label>
            <select value={reviewMode} onChange={(e) => setReviewMode(e.target.value as typeof reviewMode)}>
              <option value="off">off — 不做评审</option>
              <option value="record">record — 评审但仅记录</option>
              <option value="full">full — 评审回环（最多 2 轮返修）</option>
            </select>
          </div>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => setInstructionOpen(false)}>取消</button>
            <button
              className="btn primary"
              onClick={() => void doRun({
                reviewMode,
                ...(instruction.trim() ? { instruction: instruction.trim() } : {}),
              })}
            >
              开始运行
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}

/* ---------- 阶段说明：点运行之前先知道会发生什么 ---------- */

const ARTIFACT_LABELS: Record<string, string> = {
  feasibility: '可行性分析报告',
  srs: '需求规格说明书',
  design: '概要/详细设计说明书',
  'test-plan': '测试计划与用例',
  codebase: '可编译的代码工程',
  runbook: '部署与运维手册',
}

function StagePlaybook({ detail }: { detail: StageDetail }) {
  const { definition, materials, stage } = detail
  const upstream = definition.requiredUpstream
    .map((key) => STAGE_TITLES[key] ?? key)
    .join('、')
  const artifacts = (definition.artifactTypes ?? [])
    .map((type) => ARTIFACT_LABELS[type] ?? type)
    .join('、')
  const hasUpstream = definition.requiredUpstream.length > 0

  return (
    <details className="playbook">
      <summary>运行这个阶段会发生什么</summary>
      <ol>
        <li>
          <strong>校验门禁：</strong>
          {hasUpstream ? `上游「${upstream}」必须已批准` : '本阶段没有上游，可以最先运行'}
          ；存在未回答的阻塞问题时不允许运行。
        </li>
        <li>
          <strong>组装输入：</strong>
          项目简报 + {hasUpstream ? '上游已批准产物' : '目标与约束'} + 本阶段材料（已上传{' '}
          {materials.length} 份）+ 已回答的问题 + 你填的补充指令。
        </li>
        <li>
          <strong>生成产物：</strong>
          交给「生成产物」角色的模型，产出{artifacts || '本阶段产物'}，连同图表与追溯关系一起落库；
          信息不足时变成待回答问题，而不是编造。
        </li>
        {definition.key === 'implementation' && (
          <li>
            <strong>落盘校验：</strong>
            文件写入导出目录并运行 <code>tsc --noEmit</code>，类型错误会转成高危评审问题要求返修。
          </li>
        )}
        <li>
          <strong>回收结果：</strong>
          有阻塞问题 → 回到「待回答」，答完重跑；否则 → 「待批准」。
          批准后才作为下游依据，同时下游已批准阶段会被标记为「已过期」。
        </li>
      </ol>
      {stage.status === 'approved' && (
        <p className="playbook-hint">当前已批准：再次运行会生成新版本，并让下游阶段过期。</p>
      )}
    </details>
  )
}

/* ---------- 阶段详情整板 ---------- */

export default function StageDetailPanel({ projectId, detail, onRefresh, onNavigateStage }: StageActionsProps) {
  const { definition, artifacts, questions, reviews } = detail
  return (
    <div className="detail-panel">
      <div className="panel">
        <div className="detail-header">
          <h2>
            {definition.title}
            <span style={{ fontSize: 12, color: 'var(--text-3)', fontWeight: 400, marginLeft: 8 }}>
              {detail.stage.key}
            </span>
          </h2>
          <StageStatusBadge status={detail.stage.status} />
        </div>
        <div style={{ color: 'var(--text-2)', fontSize: 13, marginTop: 6 }}>{definition.description}</div>
        <div style={{ marginTop: 10, display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 12, color: 'var(--text-3)' }}>
          <span>必须覆盖：{definition.requiredSlots.join('、')}</span>
          <span>质量检查：{definition.qualityChecks.join('；')}</span>
        </div>
        <StagePlaybook detail={detail} />
      </div>

      <ActionBar projectId={projectId} detail={detail} onRefresh={onRefresh} onNavigateStage={onNavigateStage} />

      <MaterialPanel
        projectId={projectId}
        stageKey={detail.stage.key}
        materials={detail.materials ?? []}
        onChanged={onRefresh}
      />

      <QuestionsPanel questions={questions} onAnswered={onRefresh} />
      <ReviewPanel reviews={reviews} />

      {artifacts.length === 0 ? (
        <div className="panel" style={{ color: 'var(--text-3)', textAlign: 'center' }}>
          尚无产物。点击「运行阶段」生成。
        </div>
      ) : (
        artifacts.map((artifact) => <ArtifactView key={artifact.id} artifact={artifact} />)
      )}
    </div>
  )
}
