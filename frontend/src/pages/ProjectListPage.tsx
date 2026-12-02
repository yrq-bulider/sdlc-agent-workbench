import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../api'
import type { ProjectListItem } from '../types'
import { STAGE_ORDER } from '../types'
import { EmptyState, ErrorBox, Spinner, formatTime, useToast } from '../components/ui'

function stageDotClass(status: string): string {
  if (status === 'approved') return 'approved'
  if (status === 'running') return 'running'
  if (status === 'failed') return 'failed'
  if (status === 'awaiting_answers' || status === 'awaiting_approval' || status === 'stale') return 'attention'
  return ''
}

export default function ProjectListPage() {
  const [items, setItems] = useState<ProjectListItem[] | null>(null)
  const [error, setError] = useState<unknown>(null)
  const toast = useToast()
  const navigate = useNavigate()

  const load = () => {
    api.listProjects()
      .then((res) => setItems(res.items))
      .catch(setError)
  }

  useEffect(load, [])

  const remove = async (id: string, name: string) => {
    if (!window.confirm(`确认删除项目「${name}」？会级联删除全部阶段、产物与对话。`)) return
    try {
      await api.deleteProject(id)
      toast('项目已删除')
      load()
    } catch (e) {
      toast(`删除失败：${e instanceof Error ? e.message : String(e)}`, true)
    }
  }

  return (
    <div className="page">
      <section className="hero">
        <span className="hero-eyebrow">软件工程全流程 · 多智能体协作</span>
        <h1>你负责给材料，智能体负责补齐整条研发链路</h1>
        <p>
          每个阶段都可以上传你已有的东西——时序图、需求草稿、接口文档、建表脚本、样例代码。
          智能体会以这些材料为依据，补齐其余产物，并在缺失处向你提问；产物经你批准后才作为下游依据，最终落到可运行代码。
        </p>
        <div className="hero-flow">
          <div className="hero-step">
            <div className="n">01</div>
            <div className="t">上传阶段材料</div>
            <div className="d">时序图 / 草稿 / 接口文档，任意阶段都能传，也能从中间阶段切入。</div>
          </div>
          <div className="hero-step">
            <div className="n">02</div>
            <div className="t">智能体补齐上下游</div>
            <div className="d">上游缺失则反推补全，下游缺依据则开启协商，缺口一律问你而不是编造。</div>
          </div>
          <div className="hero-step">
            <div className="n">03</div>
            <div className="t">多智能体评审与仲裁</div>
            <div className="d">生成方与评审方对话，超轮或契约违规升级仲裁，结论只作建议、由你确认。</div>
          </div>
          <div className="hero-step">
            <div className="n">04</div>
            <div className="t">产出可运行代码</div>
            <div className="d">编码阶段文件落盘并跑类型检查，需求—设计—测试—代码全程可追溯。</div>
          </div>
        </div>
      </section>

      <div className="page-head">
        <h2>我的项目（{items?.length ?? 0}）</h2>
        <Link to="/projects/new" className="btn primary">+ 新建项目</Link>
      </div>

      <ErrorBox error={error} />
      {!items && !error && (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 60 }}><Spinner /></div>
      )}
      {items && items.length === 0 && (
        <EmptyState icon="📋" text="还没有项目。点击右上角「新建项目」，从任意阶段切入开始。" />
      )}

      <div className="project-grid">
        {items?.map(({ project, stages, progress }) => {
          const ordered = [...stages].sort((a, b) => a.order - b.order)
          return (
            <div
              key={project.id}
              className="card project-card"
              onClick={() => navigate(`/projects/${project.id}`)}
              style={{ cursor: 'pointer' }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                <h3 style={{ flex: 1 }}>{project.name}</h3>
                {project.entryMode === 'anchor' && (
                  <span className="badge purple">锚点模式</span>
                )}
              </div>
              <p className="one-liner">{project.oneLiner || '（无一句话描述）'}</p>
              <div className="stage-dots" title="六个阶段状态">
                {STAGE_ORDER.map((key) => {
                  const stage = ordered.find((s) => s.key === key)
                  return (
                    <span
                      key={key}
                      className={`stage-dot ${stage ? stageDotClass(stage.status) : ''}`}
                    />
                  )
                })}
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${progress.percent}%` }} />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', fontSize: 12, color: 'var(--text-3)' }}>
                <span style={{ flex: 1 }}>
                  {progress.approved}/{progress.total} 阶段已批准 · {progress.percent}%
                </span>
                <span>{formatTime(project.updatedAt)}</span>
                <button
                  className="btn sm danger"
                  style={{ marginLeft: 8 }}
                  onClick={(e) => {
                    e.stopPropagation()
                    void remove(project.id, project.name)
                  }}
                >
                  删除
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
