import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import type { AutopilotDetail, AutopilotJob, StageKey } from '../types'
import { STAGE_ORDER, STAGE_TITLES } from '../types'
import { Badge, Modal, errorText, formatTime, useToast } from './ui'

const JOB_STATUS_COLOR: Record<AutopilotJob['status'], string> = {
  queued: 'grey',
  running: 'blue',
  paused: 'orange',
  blocked: 'orange',
  done: 'green',
  failed: 'red',
  cancelled: 'grey',
}

const STEP_STATUS_LABEL: Record<string, string> = {
  pending: '待执行',
  running: '执行中',
  done: '完成',
  failed: '失败',
  skipped: '跳过',
  waiting_human: '等待人工',
}

const JOB_STATUS_LABEL: Record<AutopilotJob['status'], string> = {
  queued: '排队中',
  running: '执行中',
  paused: '已暂停',
  blocked: '等待人工',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
}

const ACTIVE_STATUSES = ['queued', 'running', 'paused', 'blocked'] as const

/** 按契约 9：202 后 800ms 轮询直到终态 */
export default function AutopilotBar({ projectId, onChanged, onGoAction }: {
  projectId: string
  onChanged: () => void
  onGoAction: (hint: string) => void
}) {
  const [jobs, setJobs] = useState<AutopilotJob[]>([])
  const [detail, setDetail] = useState<AutopilotDetail | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [onBlocking, setOnBlocking] = useState<'pause' | 'assume' | 'skip'>('pause')
  const [autoApprove, setAutoApprove] = useState(true)
  const [reviewMode, setReviewMode] = useState<'off' | 'record' | 'full'>('full')
  const [targetStage, setTargetStage] = useState<StageKey>('deployment')
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const pollRef = useRef<number | null>(null)

  const activeJob = jobs.find((j) => (ACTIVE_STATUSES as readonly string[]).includes(j.status)) ?? null

  const stopPolling = () => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current)
      pollRef.current = null
    }
  }

  useEffect(() => stopPolling, [])

  const loadJobs = () => {
    api.listAutopilot(projectId).then((res) => setJobs(res.items)).catch(() => {})
  }
  useEffect(loadJobs, [projectId])

  // 切换项目时清掉上一个项目的作业详情
  useEffect(() => {
    setDetail(null)
    setJobs([])
  }, [projectId])

  // 轮询进行中作业的详情；作业结束后保留最后一份详情，让用户看得到每一步结果
  useEffect(() => {
    stopPolling()
    if (!activeJob) return
    const poll = () => {
      api.getAutopilot(activeJob.id)
        .then((d) => {
          setDetail(d)
          if (!(ACTIVE_STATUSES as readonly string[]).includes(d.job.status)) {
            stopPolling()
            loadJobs()
            onChanged()
          }
        })
        .catch(() => stopPolling())
    }
    poll()
    pollRef.current = window.setInterval(poll, 800)
    return stopPolling
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeJob?.id])

  const create = async () => {
    setBusy(true)
    try {
      const res = await api.createAutopilot(projectId, { onBlocking, autoApprove, reviewMode, targetStage })
      toast('作业已创建')
      setCreateOpen(false)
      await api.autopilotAction(res.job.id, 'run')
      loadJobs()
      onChanged()
    } catch (e) {
      toast(errorText(e), true)
    } finally {
      setBusy(false)
    }
  }

  const action = async (jobId: string, act: 'pause' | 'resume' | 'cancel' | 'retry') => {
    try {
      await api.autopilotAction(jobId, act)
      loadJobs()
      onChanged()
      toast('操作已执行')
    } catch (e) {
      toast(errorText(e), true)
    }
  }

  const step = async (jobId: string) => {
    try {
      const res = await api.autopilotStep(jobId)
      toast(`步进结果：${res.outcome}`)
      loadJobs()
      onChanged()
    } catch (e) {
      toast(errorText(e), true)
    }
  }

  return (
    <div className="panel autopilot-bar">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 14 }}>自动作业</strong>
        {activeJob ? (
          <Badge color={JOB_STATUS_COLOR[activeJob.status]}>{JOB_STATUS_LABEL[activeJob.status]}</Badge>
        ) : detail ? (
          <Badge color={JOB_STATUS_COLOR[detail.job.status]}>
            上次作业 · {JOB_STATUS_LABEL[detail.job.status]}
          </Badge>
        ) : (
          <span style={{ fontSize: 12, color: 'var(--text-3)' }}>无进行中作业</span>
        )}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          {!activeJob && (
            <button className="btn sm primary" onClick={() => setCreateOpen(true)}>建作业并启动</button>
          )}
          {detail && (
            <>
              {detail.job.status === 'running' && (
                <button className="btn sm" onClick={() => void action(detail.job.id, 'pause')}>暂停</button>
              )}
              {(detail.job.status === 'paused' || detail.job.status === 'blocked') && (
                <button className="btn sm primary" onClick={() => void action(detail.job.id, 'resume')}>继续</button>
              )}
              {detail.job.status === 'paused' && (
                <button className="btn sm" onClick={() => void step(detail.job.id)} title="同步跑一步（调试用）">单步</button>
              )}
              {detail.job.status === 'failed' && (
                <button className="btn sm primary" onClick={() => void action(detail.job.id, 'retry')}>重试失败步骤</button>
              )}
              {(detail.job.status === 'queued' || detail.job.status === 'running' ||
                detail.job.status === 'paused' || detail.job.status === 'blocked') && (
                <button className="btn sm danger" onClick={() => void action(detail.job.id, 'cancel')}>取消作业</button>
              )}
            </>
          )}
        </div>
      </div>

      {detail && (
        <>
          {detail.job.status === 'blocked' && detail.waiting && (
            <div className="notice-box warn" style={{ margin: 0 }}>
              <strong>作业暂停等人：</strong>{detail.waiting.reason}
              <div style={{ marginTop: 4 }}>
                <button className="btn sm" onClick={() => onGoAction(detail.waiting!.reason)}>去处理</button>
              </div>
            </div>
          )}
          {detail.job.error && <div className="error-box" style={{ margin: 0 }}>{detail.job.error}</div>}

          <div className="job-steps">
            {detail.steps.map((s) => (
              <div key={s.id} className={`job-step ${s.status}`}>
                <span className="step-seq">{s.seq}</span>
                <span className="step-stage">{STAGE_TITLES[s.stageKey]}</span>
                <Badge color="grey">{s.action === 'infer' ? '反推' : '推进'}</Badge>
                <span>{STEP_STATUS_LABEL[s.status]}</span>
                {s.attempts > 1 && <span style={{ color: 'var(--text-3)' }}>×{s.attempts}</span>}
                {s.note && <span style={{ color: 'var(--text-3)' }} title={s.note}>{s.note.slice(0, 30)}</span>}
              </div>
            ))}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
            创建于 {formatTime(detail.job.createdAt)} · 策略：阻塞时
            {detail.job.onBlocking === 'pause' ? '暂停' : detail.job.onBlocking === 'assume' ? '用假设' : '跳过'}
            {detail.job.autoApprove ? ' · 自动批准' : ' · 手动批准'} · 评审 {detail.job.reviewMode}
            {detail.pendingInterventions > 0 && ` · ${detail.pendingInterventions} 条待生效干预`}
          </div>
        </>
      )}

      {createOpen && (
        <Modal title="创建自动作业" onClose={() => setCreateOpen(false)}>
          <div className="form-row">
            <label>遇到阻塞问题时</label>
            <select value={onBlocking} onChange={(e) => setOnBlocking(e.target.value as typeof onBlocking)}>
              <option value="pause">暂停等人回答</option>
              <option value="assume">采用默认假设继续</option>
              <option value="skip">跳过该阶段</option>
            </select>
          </div>
          <div className="form-row">
            <label>评审模式</label>
            <select value={reviewMode} onChange={(e) => setReviewMode(e.target.value as typeof reviewMode)}>
              <option value="off">off — 不评审（最快）</option>
              <option value="record">record — 记录不返修</option>
              <option value="full">full — 评审回环（最扎实）</option>
            </select>
          </div>
          <div className="form-row">
            <label>目标阶段</label>
            <select value={targetStage} onChange={(e) => setTargetStage(e.target.value as StageKey)}>
              {STAGE_ORDER.map((key) => (
                <option key={key} value={key}>{STAGE_TITLES[key]}</option>
              ))}
            </select>
          </div>
          <div className="form-row" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              id="autoApprove"
              type="checkbox"
              checked={autoApprove}
              onChange={(e) => setAutoApprove(e.target.checked)}
              style={{ width: 'auto' }}
            />
            <label htmlFor="autoApprove" style={{ margin: 0 }}>无高危问题时自动批准</label>
          </div>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => setCreateOpen(false)}>取消</button>
            <button className="btn primary" disabled={busy} onClick={() => void create()}>
              {busy ? '创建中…' : '创建并启动'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
