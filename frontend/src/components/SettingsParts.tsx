import { useState } from 'react'
import { AGENT_ROLE_META, STAGE_TITLES } from '../types'
import type {
  AgentRole,
  ModelProviderView,
  ModelTestResult,
  ProviderPreset,
  RoleAssignment,
  StageAssignment,
  StageKey,
} from '../types'
import { Spinner } from './ui'

/** 本地草稿：apiKeyDraft 为 undefined 表示"沿用原 Key"，空串表示"清除" */
export interface DraftProvider extends ModelProviderView {
  apiKeyDraft?: string
}

export const MODEL_HINTS_ID = 'model-hints'

/* ------------------------------------------------------------------ */

export function ProviderCard({
  provider,
  presets,
  testModel,
  canRemove,
  onChange,
  onRemove,
  onTest,
}: {
  provider: DraftProvider
  presets: ProviderPreset[]
  testModel: string
  canRemove: boolean
  onChange: (patch: Partial<DraftProvider>) => void
  onRemove: () => void
  onTest: () => Promise<ModelTestResult>
}) {
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<ModelTestResult | null>(null)
  const preset = presets.find((item) => provider.baseURL.startsWith(item.baseURL))

  const runTest = async () => {
    setTesting(true)
    setResult(null)
    try {
      setResult(await onTest())
    } catch (error) {
      setResult({
        ok: false,
        latencyMs: 0,
        provider: provider.name,
        model: testModel,
        message: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="provider-card">
      <div className="provider-head">
        <input
          className="provider-name"
          value={provider.name}
          onChange={(event) => onChange({ name: event.target.value })}
          placeholder="供应商名称"
        />
        {provider.keySet ? (
          <span className="badge green">已配置 Key</span>
        ) : (
          <span className="badge grey">未配置 Key</span>
        )}
        {canRemove && (
          <button className="btn sm ghost" onClick={onRemove} title="删除供应商">
            删除
          </button>
        )}
      </div>

      <div className="provider-grid">
        <label className="mini">
          Base URL
          <input
            value={provider.baseURL}
            onChange={(event) => onChange({ baseURL: event.target.value })}
            placeholder="https://api.deepseek.com/v1"
            spellCheck={false}
          />
        </label>
        <label className="mini">
          API Key
          <div className="key-row">
            <input
              type="password"
              value={provider.apiKeyDraft ?? ''}
              placeholder={provider.keySet ? `已保存：${provider.keyMask}` : '粘贴 Key'}
              onChange={(event) =>
                onChange({ apiKeyDraft: event.target.value === '' ? undefined : event.target.value })
              }
              spellCheck={false}
            />
            {provider.keySet && (
              <button
                className="btn sm ghost"
                onClick={() => onChange({ apiKeyDraft: '' })}
                title="从数据库移除这把 Key"
              >
                清除
              </button>
            )}
          </div>
        </label>
      </div>

      <div className="provider-foot">
        {preset?.note && <span className="hint">{preset.note}</span>}
        <button className="btn sm" onClick={runTest} disabled={testing}>
          {testing ? <Spinner /> : null}
          {testing ? '测试中' : `测试连接（${testModel || '未选模型'}）`}
        </button>
      </div>

      {result && (
        <div className={`test-result ${result.ok ? 'ok' : 'fail'}`}>
          {result.ok
            ? `连通正常 · ${result.latencyMs}ms · ${result.model}${result.reply ? ` · 回复「${result.reply}」` : ''}`
            : `连接失败${result.status ? `（HTTP ${result.status}）` : ''}：${result.message ?? '未知错误'}`}
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */

export function RoleRow({
  role,
  assignment,
  providers,
  onChange,
}: {
  role: AgentRole
  assignment: RoleAssignment
  providers: DraftProvider[]
  onChange: (patch: Partial<RoleAssignment>) => void
}) {
  const meta = AGENT_ROLE_META[role]
  return (
    <div className="role-row">
      <div className="role-meta">
        <div className="role-name">
          {meta.title}
          <span className="mono role-key">{role}</span>
        </div>
        <div className="role-desc">{meta.desc}</div>
      </div>
      <div className="role-controls">
        <select
          value={assignment.providerId}
          onChange={(event) => onChange({ providerId: event.target.value })}
          title="供应商"
        >
          {providers.map((provider) => (
            <option key={provider.id} value={provider.id}>
              {provider.name || provider.id}
            </option>
          ))}
        </select>
        <input
          list={MODEL_HINTS_ID}
          value={assignment.model}
          onChange={(event) => onChange({ model: event.target.value })}
          placeholder="模型名"
          spellCheck={false}
        />
      </div>
      <div className="role-nums">
        <label className="mini inline">
          温度
          <input
            type="number"
            step="0.1"
            min="0"
            max="2"
            value={assignment.temperature}
            onChange={(event) => onChange({ temperature: Number(event.target.value) })}
          />
        </label>
        <label className="mini inline">
          上限
          <input
            type="number"
            step="500"
            min="64"
            value={assignment.maxTokens}
            onChange={(event) => onChange({ maxTokens: Number(event.target.value) })}
          />
        </label>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */

export function StageRow({
  stage,
  assignment,
  providers,
  generateProviderName,
  onChange,
}: {
  stage: StageKey
  assignment?: StageAssignment
  providers: DraftProvider[]
  generateProviderName: string
  onChange: (next: StageAssignment | undefined) => void
}) {
  const enabled = Boolean(assignment)
  return (
    <div className={`stage-override ${enabled ? 'on' : ''}`}>
      <label className="stage-toggle">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) =>
            onChange(event.target.checked ? { model: '', providerId: undefined } : undefined)
          }
        />
        <span>{STAGE_TITLES[stage]}</span>
      </label>
      {enabled ? (
        <>
          <select
            value={assignment?.providerId ?? ''}
            onChange={(event) =>
              onChange({
                model: assignment?.model ?? '',
                providerId: event.target.value || undefined,
              })
            }
            title="供应商"
          >
            <option value="">继承：{generateProviderName}</option>
            {providers.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.name || provider.id}
              </option>
            ))}
          </select>
          <input
            list={MODEL_HINTS_ID}
            value={assignment?.model ?? ''}
            onChange={(event) => onChange({ ...assignment, model: event.target.value })}
            placeholder="换一个更强的模型"
            spellCheck={false}
          />
        </>
      ) : (
        <span className="hint">沿用生成模型</span>
      )}
    </div>
  )
}
