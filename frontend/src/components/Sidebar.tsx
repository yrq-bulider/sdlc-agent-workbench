import { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import type {
  ArbitrationItem,
  ArbitrationPayload,
  ChangeRequest,
  CodeTree,
  NegotiationItem,
  ThreadDetail,
  ThreadSummary,
  TraceGraph,
  StageDetail,
} from '../types'
import { STAGE_TITLES } from '../types'
import { Badge, EmptyState, ErrorBox, Modal, Spinner, errorText, formatTime, useToast } from './ui'
import { CodeBlock } from './BlockRenderer'

/** 与后端 domain/arbitration.ts 的 TRIGGER_LABELS 对齐：枚举值不能直接给用户看 */
const TRIGGER_LABELS: Record<string, string> = {
  rounds_exhausted: '返修轮次用尽',
  repeated_critique: '连续多轮批评同一问题',
  unresolved_high: '高优先级问题两轮未解决',
  agent_failure: 'Agent 调用失败',
  manual: '人工手动发起',
}

const VERDICT_LABELS: Record<string, string> = {
  uphold_review: '支持评审方（要求返修）',
  uphold_generation: '支持生成方（可带风险放行）',
  partial: '部分采纳',
  insufficient_evidence: '证据不足（转人工）',
}

/* ================= 对话时间线 ================= */

const KIND_LABELS: Record<string, string> = {
  proposal: '提案',
  critique: '评审意见',
  revision: '修订',
  accept: '接受',
  reject: '拒绝',
  escalate: '升级',
  summary: '摘要',
  directive: '人工指令',
  verdict: '裁决',
}

const THREAD_TYPE_LABELS: Record<string, string> = {
  review: '评审回环',
  negotiation: '协商',
  arbitration: '仲裁',
}

const THREAD_STATUS_COLOR: Record<string, string> = {
  open: 'blue',
  resolved: 'green',
  escalated: 'purple',
  aborted: 'grey',
}

function DialogueTab({ projectId }: { projectId: string }) {
  const [threads, setThreads] = useState<ThreadSummary[] | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [openThread, setOpenThread] = useState<ThreadDetail | null>(null)
  const [showSummary, setShowSummary] = useState(false)

  useEffect(() => {
    api.listThreads(projectId)
      .then((res) => setThreads(res.items))
      .catch(setError)
  }, [projectId])

  const open = async (id: string) => {
    try {
      setOpenThread(await api.getThread(id))
      setShowSummary(false)
    } catch (e) {
      setError(e)
    }
  }

  return (
    <div>
      <ErrorBox error={error} />
      {!threads && !error && <div style={{ textAlign: 'center', padding: 20 }}><Spinner /></div>}
      {threads && threads.length === 0 && (
        <EmptyState icon="💬" text="还没有协作对话。运行阶段（评审模式）或触发协商后会出现。" />
      )}
      {threads?.map(({ thread, messageCount, windowSize, lastMessage }) => (
        <button key={thread.id} className="thread-item" onClick={() => void open(thread.id)}>
          <div className="subject">{thread.subject}</div>
          <div className="meta">
            <Badge color={THREAD_STATUS_COLOR[thread.status]}>{thread.status}</Badge>
            <span>{THREAD_TYPE_LABELS[thread.type]}</span>
            <span>{messageCount} 条消息 · 窗口 {windowSize}</span>
            {thread.status === 'open' && <span>第 {thread.round}/{thread.maxRounds} 轮</span>}
          </div>
          {lastMessage && (
            <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              最新：{lastMessage.content.slice(0, 60)}
            </div>
          )}
        </button>
      ))}

      {openThread && (
        <Modal title={openThread.thread.subject} onClose={() => setOpenThread(null)}>
          <div style={{ marginBottom: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Badge color={THREAD_STATUS_COLOR[openThread.thread.status]}>{openThread.thread.status}</Badge>
            <Badge color="grey">{THREAD_TYPE_LABELS[openThread.thread.type]}</Badge>
            {openThread.thread.targetStage && (
              <Badge color="cyan">→ {STAGE_TITLES[openThread.thread.targetStage]}</Badge>
            )}
          </div>

          {openThread.context.compactedCount > 0 && (
            <>
              <div className="compact-fold" onClick={() => setShowSummary(!showSummary)}>
                {showSummary ? '收起摘要' : `上方 ${openThread.context.compactedCount} 条已压缩为摘要（点击展开）`}
              </div>
              {showSummary && (
                <div className="compact-summary">{openThread.context.summary || '（摘要为空）'}</div>
              )}
            </>
          )}

          <div className="msg-list" style={{ marginTop: 10 }}>
            {openThread.messages.map((msg) => (
              <div key={msg.id} className={`msg-bubble msg-kind-${msg.kind}`}>
                <div className="msg-head">
                  <span className="agent-name">{msg.from}</span>
                  <span>→ {msg.to}</span>
                  <Badge color="grey">{KIND_LABELS[msg.kind]}</Badge>
                  {!msg.inWindow && <span title="已滑出 10 条窗口">窗口外</span>}
                  <span style={{ marginLeft: 'auto' }}>#{msg.seq} · 第{msg.round}轮</span>
                </div>
                <div className="msg-content">{msg.content}</div>
              </div>
            ))}
          </div>
        </Modal>
      )}
    </div>
  )
}

/* ================= 协商 ================= */

function NegotiationTab({ projectId, onChanged }: { projectId: string; onChanged: () => void }) {
  const [items, setItems] = useState<NegotiationItem[] | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const toast = useToast()

  const load = () => {
    api.listNegotiations(projectId).then((res) => setItems(res.items)).catch(setError)
  }
  useEffect(load, [projectId])

  const act = async (key: string, fn: () => Promise<unknown>, okMsg: string) => {
    setBusy(key)
    try {
      await fn()
      toast(okMsg)
      load()
      onChanged()
    } catch (e) {
      toast(errorText(e), true)
    } finally {
      setBusy(null)
    }
  }

  const changeStatusLabel = (change: ChangeRequest) => {
    const map: Record<string, [string, string]> = {
      analyzed: ['grey', '已分析'],
      proposed: ['blue', '待应答'],
      answered: ['orange', '草案待确认'],
      applied: ['green', '已升版'],
      rejected: ['red', '已拒绝'],
      cancelled: ['grey', '已取消'],
    }
    const [color, label] = map[change.status] ?? ['grey', change.status]
    return <Badge color={color}>{label}</Badge>
  }

  return (
    <div>
      <ErrorBox error={error} />
      {!items && !error && <div style={{ textAlign: 'center', padding: 20 }}><Spinner /></div>}
      {items && items.length === 0 && (
        <EmptyState icon="🤝" text="没有协商。下游发现上游缺失时会自动开启。" />
      )}
      {items?.filter((item) => Boolean(item.change)).map(({ thread, change }) => (
        <div key={thread.id} className={`nego-card ${thread.status === 'open' ? 'open' : ''}`}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
            <strong style={{ fontSize: 13, flex: 1 }}>{thread.subject}</strong>
            {changeStatusLabel(change)}
            {change.response && change.status === 'answered' && (
              <span className="draft-notice">草案 · 确认后才生效</span>
            )}
          </div>

          <div style={{ fontSize: 12.5, marginBottom: 6 }}>
            <div><strong>诉求：</strong>{change.description}</div>
            {change.reason && <div style={{ color: 'var(--text-2)' }}>理由：{change.reason}</div>}
            {thread.targetStage && (
              <div style={{ color: 'var(--text-3)', fontSize: 11.5 }}>
                {STAGE_TITLES[thread.stageKey]} Agent → 请求 {STAGE_TITLES[thread.targetStage]} Agent 补充
              </div>
            )}
          </div>

          {change.response ? (
            <div style={{ marginTop: 8 }}>
              <div className="section-title" style={{ fontSize: 12 }}>
                上游 Agent 草案（{change.response.decision === 'accept' ? '接受' : change.response.decision === 'counter' ? '反提案' : '澄清'}）
              </div>
              {change.response.summary && (
                <div style={{ fontSize: 12, marginBottom: 4 }}>{change.response.summary}</div>
              )}
              {change.response.rationale && (
                <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 6 }}>{change.response.rationale}</div>
              )}
              {(change.response.operations ?? []).map((op, i) => (
                <div key={i} className={`op-row op-${op.op === 'add_requirement' ? 'add' : 'update'}`}>
                  <span className="op-kind">{op.op === 'add_requirement' ? '新增需求' : '修订需求'}</span>
                  <div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
                      {op.reqId}
                      {op.priority && <span style={{ marginLeft: 6 }}>{op.priority}</span>}
                    </div>
                    {op.text && <div>{op.text}</div>}
                    {op.reason && (
                      <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>依据：{op.reason}</div>
                    )}
                  </div>
                </div>
              ))}
              {(change.response.openQuestions ?? []).length > 0 && (
                <div className="notice-box warn" style={{ fontSize: 12 }}>
                  待确认问题：{(change.response.openQuestions ?? []).join('；')}
                </div>
              )}
            </div>
          ) : (
            thread.status === 'open' && (
              <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 8 }}>上游 Agent 尚未应答。</div>
            )
          )}

          {thread.status === 'open' && (
            <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
              {!change.response && (
                <button
                  className="btn sm primary"
                  disabled={busy !== null}
                  onClick={() => void act(thread.id, () => api.respondThread(thread.id), '已生成应答草案')}
                >
                  {busy === thread.id ? '应答中…' : '让上游 Agent 应答'}
                </button>
              )}
              {change.response && change.status === 'answered' && (
                <>
                  <button
                    className="btn sm primary"
                    disabled={busy !== null}
                    title="确认后草案落版升版，下游产物置为过期（stale）"
                    onClick={() => void act(`${thread.id}-ok`, () => api.confirmChange(change.id, true), '已确认升版，下游已标记过期')}
                  >
                    确认升版
                  </button>
                  <button
                    className="btn sm danger"
                    disabled={busy !== null}
                    title="拒绝该变更：不升版，协商线程关闭"
                    onClick={() => void act(`${thread.id}-no`, () => api.confirmChange(change.id, false), '已拒绝该变更')}
                  >
                    拒绝
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

/* ================= 仲裁 ================= */

function ArbitrationTab({ projectId, onChanged }: { projectId: string; onChanged: () => void }) {
  const [items, setItems] = useState<ArbitrationItem[] | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [overrideOpen, setOverrideOpen] = useState<string | null>(null)
  const [overrideVerdict, setOverrideVerdict] = useState('')
  const toast = useToast()

  const load = () => {
    api.listArbitrations(projectId).then((res) => setItems(res.items)).catch(setError)
  }
  useEffect(load, [projectId])

  const act = async (key: string, fn: () => Promise<unknown>, okMsg: string) => {
    setBusy(key)
    try {
      await fn()
      toast(okMsg)
      load()
      onChanged()
    } catch (e) {
      toast(errorText(e), true)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div>
      <ErrorBox error={error} />
      {!items && !error && <div style={{ textAlign: 'center', padding: 20 }}><Spinner /></div>}
      {items && items.length === 0 && (
        <EmptyState icon="⚖️" text="没有待裁决线程。评审回环超轮或契约违规时会升级到仲裁。" />
      )}
      {items?.map(({ thread, scan, arbitration }) => {
        const payload = (arbitration?.payload ?? null) as ArbitrationPayload | null
        return (
        <div key={thread.id} className="arbi-card open">
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
            <strong style={{ fontSize: 13, flex: 1 }}>{thread.subject}</strong>
            <Badge color="purple">已升级</Badge>
            {payload && <span className="draft-notice">AI 建议 · 需要你确认</span>}
          </div>

          {scan.triggers.length > 0 && (
            <div style={{ fontSize: 12, marginBottom: 6 }}>
              <strong>触发理由：</strong>
              {scan.triggers.map((trigger) => TRIGGER_LABELS[trigger] ?? trigger).join('；')}
            </div>
          )}
          {scan.escalationReason && (
            <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 6 }}>
              <strong>升级说明：</strong>{scan.escalationReason}
            </div>
          )}

          {payload ? (
            <div className="notice-box" style={{ margin: '8px 0' }}>
              <div style={{ fontSize: 12.5 }}>
                <strong>建议结论：</strong>{VERDICT_LABELS[payload.verdict] ?? payload.verdict}
                <span style={{ color: 'var(--text-3)', marginLeft: 8, fontSize: 11.5 }}>
                  置信度 {Math.round((payload.confidence ?? 0) * 100)}%
                </span>
              </div>
              <div style={{ fontSize: 12, marginTop: 4 }}>{payload.rationale}</div>
              {(payload.acceptedIssues?.length ?? 0) > 0 && (
                <div style={{ fontSize: 11.5, marginTop: 4, color: 'var(--text-2)' }}>
                  支持的评审问题：{payload.acceptedIssues.join('；')}
                </div>
              )}
              {(payload.rejectedIssues?.length ?? 0) > 0 && (
                <div style={{ fontSize: 11.5, marginTop: 2, color: 'var(--text-2)' }}>
                  驳回的评审问题：{payload.rejectedIssues.join('；')}
                </div>
              )}
              {payload.evidence && (
                <div style={{ fontSize: 11.5, marginTop: 4, color: 'var(--text-3)' }}>
                  证据：{payload.evidence.messages} 条消息 · {payload.evidence.critiques} 轮批评 ·
                  {payload.evidence.readFullThread ? ' 已读全文' : ' 仅读窗口'}
                </div>
              )}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 8 }}>尚未请求 AI 建议。</div>
          )}

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {!payload && (
              <button
                className="btn sm"
                disabled={busy !== null}
                onClick={() => void act(thread.id, () => api.arbitrate(thread.id), '已生成 AI 建议')}
              >
                {busy === thread.id ? '生成中…' : '请求 AI 建议'}
              </button>
            )}
            {payload && (
              <>
                <button
                  className="btn sm primary"
                  disabled={busy !== null}
                  title="采纳建议并裁决线程"
                  onClick={() => void act(`${thread.id}-ok`, () => api.confirmArbitration(thread.id, true), '已确认建议，线程已裁决')}
                >
                  确认建议
                </button>
                <button className="btn sm" disabled={busy !== null} onClick={() => { setOverrideOpen(thread.id); setOverrideVerdict('') }}>
                  覆写
                </button>
              </>
            )}
          </div>

          {overrideOpen === thread.id && (
            <div style={{ marginTop: 10 }}>
              <div className="form-row" style={{ marginBottom: 8 }}>
                <label>你的裁决（替代 AI 建议）</label>
                <textarea rows={2} value={overrideVerdict} onChange={(e) => setOverrideVerdict(e.target.value)} />
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  className="btn sm primary"
                  disabled={!overrideVerdict.trim() || busy !== null}
                  onClick={() => {
                    void act(`${thread.id}-ov`, () => api.confirmArbitration(thread.id, true, undefined, overrideVerdict.trim()), '已按你的裁决定论')
                    setOverrideOpen(null)
                  }}
                >
                  提交裁决
                </button>
                <button className="btn sm ghost" onClick={() => setOverrideOpen(null)}>取消</button>
              </div>
            </div>
          )}
        </div>
        )
      })}
    </div>
  )
}

/* ================= 追溯 ================= */

function TraceTab({ projectId }: { projectId: string }) {
  const [graph, setGraph] = useState<TraceGraph | null>(null)
  const [error, setError] = useState<unknown>(null)

  useEffect(() => {
    api.getTrace(projectId).then(setGraph).catch(setError)
  }, [projectId])

  if (error) return <ErrorBox error={error} />
  if (!graph) return <div style={{ textAlign: 'center', padding: 20 }}><Spinner /></div>
  if (graph.matrix.length === 0 && graph.edges.length === 0) {
    return <EmptyState icon="🔗" text="还没有追溯关系。需求和设计产物建立追溯边后展示。" />
  }

  const broken = graph.matrix.filter((row) => !row.covered)
  return (
    <div>
      <div className="section-title">
        需求覆盖矩阵（{graph.matrix.length} 条需求）
        {broken.length > 0 && <Badge color="red">{broken.length} 条断链</Badge>}
      </div>
      <table className="trace-table">
        <thead>
          <tr><th>需求</th><th>设计</th><th>测试</th><th>状态</th></tr>
        </thead>
        <tbody>
          {graph.matrix.map((row) => (
            <tr key={row.requirement}>
              <td className="mono">{row.requirement}</td>
              <td className="mono">{row.designs.length > 0 ? row.designs.join(', ') : <span className="trace-broken">断链</span>}</td>
              <td className="mono">{row.tests.length > 0 ? row.tests.join(', ') : <span className="trace-broken">断链</span>}</td>
              <td className={row.covered ? 'trace-ok' : 'trace-broken'}>{row.covered ? '✓ 覆盖' : '✗ 断链'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ marginTop: 14, fontSize: 12, color: 'var(--text-3)' }}>
        共 {graph.nodes.length} 个节点、{graph.edges.length} 条追溯边。
      </div>
    </div>
  )
}

/* ================= 代码浏览器 ================= */

function CodeTab({ projectId, onChanged }: { projectId: string; onChanged: () => void }) {
  const [tree, setTree] = useState<CodeTree | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [fileContent, setFileContent] = useState<{ path: string; language: string; content: string } | null>(null)
  const [rechecking, setRechecking] = useState(false)
  const toast = useToast()

  const load = () => {
    api.getCode(projectId).then(setTree).catch(setError)
  }
  useEffect(load, [projectId])

  const openFile = async (path: string) => {
    setSelected(path)
    try {
      setFileContent(await api.getCodeFile(projectId, path))
    } catch (e) {
      toast(errorText(e), true)
    }
  }

  const recheck = async () => {
    setRechecking(true)
    try {
      const res = await api.recheckCode(projectId)
      toast(res.pass ? '类型校验通过' : `类型校验未通过：${res.diagnostics.length} 个诊断`, !res.pass)
      onChanged()
    } catch (e) {
      toast(errorText(e), true)
    } finally {
      setRechecking(false)
    }
  }

  if (error) return <ErrorBox error={error} />
  if (!tree) return <div style={{ textAlign: 'center', padding: 20 }}><Spinner /></div>
  if (!tree.generated) {
    return <EmptyState icon="📦" text="代码尚未生成。运行「编码实现」阶段后，文件会落盘并在这里展示。" />
  }

  // 按路径组装目录树（扁平排序即可，层级用缩进）
  const sorted = [...tree.files].sort((a, b) => a.path.localeCompare(b.path))

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
        <span className="section-title" style={{ margin: 0 }}>
          代码产物（{tree.summary?.fileCount ?? 0} 文件 · {tree.summary?.lineCount ?? 0} 行）
        </span>
        <button className="btn sm" disabled={rechecking} onClick={() => void recheck()} title="重新跑 tsc --noEmit">
          {rechecking ? '校验中…' : '重新校验'}
        </button>
        {!tree.tscAvailable && <Badge color="orange">tsc 不可用（类型校验跳过）</Badge>}
      </div>

      <div className="code-tree">
        {sorted.map((file) => {
          const depth = file.path.split('/').length - 1
          return (
            <button
              key={file.path}
              className={`tree-row ${selected === file.path ? 'selected' : ''}`}
              style={{ paddingLeft: 6 + depth * 14 }}
              onClick={() => void openFile(file.path)}
            >
              <span>{file.path.split('/').pop()}</span>
              <span className="lines">{file.lineCount} 行</span>
            </button>
          )
        })}
      </div>

      {fileContent && (
        <Modal title={fileContent.path} onClose={() => setFileContent(null)}>
          <CodeBlock language={fileContent.language} source={fileContent.content} />
        </Modal>
      )}
    </div>
  )
}

/* ================= 运行记录 ================= */

function RunsTab({ detail }: { detail: StageDetail | null }) {
  const latest = detail?.latestRun ?? null
  if (!latest) return <EmptyState icon="▶️" text="当前阶段还没有运行记录。" />
  return (
    <div>
      <div className="section-title">最近一次运行</div>
      <table className="trace-table">
        <tbody>
          <tr><th>阶段</th><td>{STAGE_TITLES[latest.stageKey]}</td></tr>
          <tr><th>模型</th><td className="mono">{latest.model}</td></tr>
          <tr><th>状态</th><td>{latest.status === 'success' ? <span className="trace-ok">成功</span> : <span className="trace-broken">失败</span>}</td></tr>
          <tr><th>耗时</th><td>{(latest.durationMs / 1000).toFixed(1)} s</td></tr>
          <tr><th>时间</th><td>{formatTime(latest.createdAt)}</td></tr>
          {latest.error && <tr><th>错误</th><td className="trace-broken">{latest.error}</td></tr>}
        </tbody>
      </table>
    </div>
  )
}

/* ================= 侧栏框架 ================= */

const TABS = [
  { key: 'dialogue', label: '对话' },
  { key: 'negotiation', label: '协商' },
  { key: 'arbitration', label: '仲裁' },
  { key: 'trace', label: '追溯' },
  { key: 'code', label: '代码' },
  { key: 'runs', label: '运行' },
] as const

type TabKey = (typeof TABS)[number]['key']

export default function Sidebar({ projectId, detail, onChanged, activeTab, onTabChange }: {
  projectId: string
  detail: StageDetail | null
  onChanged: () => void
  activeTab: TabKey
  onTabChange: (tab: TabKey) => void
}) {
  const counts = useMemo(() => ({
    negotiation: detail?.openNegotiations ?? 0,
  }), [detail])

  return (
    <div className="sidebar">
      <div className="sidebar-tabs">
        {TABS.map((tab) => (
          <button
            key={tab.key}
            className={`sidebar-tab ${activeTab === tab.key ? 'active' : ''}`}
            onClick={() => onTabChange(tab.key)}
          >
            {tab.label}
            {tab.key === 'negotiation' && counts.negotiation > 0 && (
              <span className="count">{counts.negotiation}</span>
            )}
          </button>
        ))}
      </div>
      <div className="sidebar-body">
        {activeTab === 'dialogue' && <DialogueTab projectId={projectId} />}
        {activeTab === 'negotiation' && <NegotiationTab projectId={projectId} onChanged={onChanged} />}
        {activeTab === 'arbitration' && <ArbitrationTab projectId={projectId} onChanged={onChanged} />}
        {activeTab === 'trace' && <TraceTab projectId={projectId} />}
        {activeTab === 'code' && <CodeTab projectId={projectId} onChanged={onChanged} />}
        {activeTab === 'runs' && <RunsTab detail={detail} />}
      </div>
    </div>
  )
}
