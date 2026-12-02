import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import { AGENT_ROLE_META, STAGE_TITLES } from '../types'
import type {
  AgentRole,
  ModelSettingsInput,
  ModelSettingsResponse,
  ModelSettingsView,
  ModelTestResult,
  RoleAssignment,
  StageAssignment,
  StageKey,
} from '../types'
import { Badge, ErrorBox, Spinner, errorText, useToast } from '../components/ui'
import {
  MODEL_HINTS_ID,
  ProviderCard,
  RoleRow,
  StageRow,
  type DraftProvider,
} from '../components/SettingsParts'

const AGENT_ROLES = Object.keys(AGENT_ROLE_META) as AgentRole[]
const STAGES = Object.keys(STAGE_TITLES) as StageKey[]

interface Draft {
  mode: 'mock' | 'openai'
  providers: DraftProvider[]
  defaultProviderId: string
  roles: Record<AgentRole, RoleAssignment>
  stageOverrides: Partial<Record<StageKey, StageAssignment>>
}

function toDraft(settings: ModelSettingsView): Draft {
  return {
    mode: settings.mode,
    providers: settings.providers.map((item) => ({ ...item })),
    defaultProviderId: settings.defaultProviderId,
    roles: { ...settings.roles },
    stageOverrides: { ...settings.stageOverrides },
  }
}

/** 新增供应商时生成一个稳定可读的 id，避免和已保存的撞车 */
function nextProviderId(providers: DraftProvider[]): string {
  let index = providers.length + 1
  while (providers.some((item) => item.id === `p-${index}`)) index += 1
  return `p-${index}`
}

export default function ModelSettingsPage() {
  const [data, setData] = useState<ModelSettingsResponse | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [saving, setSaving] = useState(false)
  const toast = useToast()

  const load = useCallback(async () => {
    try {
      const response = await api.getModelSettings()
      setData(response)
      setDraft(toDraft(response.settings))
      setError(null)
    } catch (err) {
      setError(err)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const modelHints = useMemo(() => {
    if (!data || !draft) return []
    const hints = new Set<string>()
    for (const preset of data.presets) for (const model of preset.models) hints.add(model)
    for (const role of AGENT_ROLES) if (draft.roles[role]?.model) hints.add(draft.roles[role].model)
    for (const item of Object.values(draft.stageOverrides)) {
      if (item?.model) hints.add(item.model)
    }
    for (const provider of draft.providers) {
      const preset = data.presets.find((item) => provider.baseURL.startsWith(item.baseURL))
      for (const model of preset?.models ?? []) hints.add(model)
    }
    return [...hints]
  }, [data, draft])

  const patchProvider = (id: string, patch: Partial<DraftProvider>) => {
    setDraft((current) =>
      current
        ? {
            ...current,
            providers: current.providers.map((item) =>
              item.id === id ? { ...item, ...patch } : item,
            ),
          }
        : current,
    )
  }

  const addProvider = (presetId: string) => {
    if (!data) return
    const preset = data.presets.find((item) => item.id === presetId)
    if (!preset) return
    setDraft((current) => {
      if (!current) return current
      const id = nextProviderId(current.providers)
      return {
        ...current,
        providers: [
          ...current.providers,
          { id, name: preset.name, baseURL: preset.baseURL, keySet: false, keyMask: '' },
        ],
      }
    })
  }

  const removeProvider = (id: string) => {
    if (!draft) return
    const used =
      AGENT_ROLES.some((role) => draft.roles[role]?.providerId === id) ||
      Object.values(draft.stageOverrides).some((item) => item?.providerId === id) ||
      draft.defaultProviderId === id
    if (used) {
      toast('这个供应商仍被角色或阶段引用，先把它们切到别的供应商再删除', true)
      return
    }
    setDraft((current) =>
      current ? { ...current, providers: current.providers.filter((item) => item.id !== id) } : current,
    )
  }

  const updateRole = (role: AgentRole, patch: Partial<RoleAssignment>) => {
    setDraft((current) =>
      current
        ? { ...current, roles: { ...current.roles, [role]: { ...current.roles[role], ...patch } } }
        : current,
    )
  }

  const updateStage = (stage: StageKey, next?: StageAssignment) => {
    setDraft((current) => {
      if (!current) return current
      const stageOverrides = { ...current.stageOverrides }
      if (next) stageOverrides[stage] = next
      else delete stageOverrides[stage]
      return { ...current, stageOverrides }
    })
  }

  const testProvider = async (provider: DraftProvider): Promise<ModelTestResult> => {
    const savedIds = new Set(data?.settings.providers.map((item) => item.id) ?? [])
    const ownerRole = AGENT_ROLES.find((role) => draft?.roles[role]?.providerId === provider.id)
    const model =
      (ownerRole ? draft?.roles[ownerRole]?.model : undefined) ||
      data?.presets.find((item) => provider.baseURL.startsWith(item.baseURL))?.models[0] ||
      'deepseek-flash'
    return api.testModel({
      ...(savedIds.has(provider.id) ? { providerId: provider.id } : {}),
      baseURL: provider.baseURL,
      ...(provider.apiKeyDraft ? { apiKey: provider.apiKeyDraft } : {}),
      model,
    })
  }

  const save = async () => {
    if (!draft) return
    setSaving(true)
    try {
      const stageOverrides: ModelSettingsInput['stageOverrides'] = {}
      for (const [stage, assignment] of Object.entries(draft.stageOverrides)) {
        if (!assignment?.model.trim()) continue
        stageOverrides[stage] = {
          model: assignment.model.trim(),
          ...(assignment.providerId ? { providerId: assignment.providerId } : {}),
        }
      }
      const payload: ModelSettingsInput = {
        mode: draft.mode,
        providers: draft.providers.map((item) => ({
          id: item.id,
          name: item.name.trim() || item.id,
          baseURL: item.baseURL.trim(),
          ...(item.apiKeyDraft !== undefined ? { apiKey: item.apiKeyDraft } : {}),
        })),
        defaultProviderId: draft.defaultProviderId || draft.providers[0]?.id || '',
        roles: draft.roles,
        stageOverrides,
      }
      const response = await api.saveModelSettings(payload)
      setData(response)
      setDraft(toDraft(response.settings))
      toast(
        response.live ? '已保存，后面跑阶段就会用这些模型' : '已保存。当前仍是演示模式或缺少 Key',
      )
      window.dispatchEvent(new Event('sdlc:health-refresh'))
    } catch (err) {
      toast(errorText(err), true)
    } finally {
      setSaving(false)
    }
  }

  const reset = async () => {
    setSaving(true)
    try {
      const response = await api.resetModelSettings()
      setData(response)
      setDraft(toDraft(response.settings))
      toast('已恢复为环境变量里的配置')
      window.dispatchEvent(new Event('sdlc:health-refresh'))
    } catch (err) {
      toast(errorText(err), true)
    } finally {
      setSaving(false)
    }
  }

  if (error) {
    return (
      <div className="page">
        <ErrorBox error={error} />
        <button className="btn" style={{ marginTop: 12 }} onClick={() => void load()}>
          重新加载
        </button>
      </div>
    )
  }
  if (!data || !draft) {
    return (
      <div className="page">
        <Spinner />
      </div>
    )
  }

  const warnings = data.effective.warnings
  const generateProviderName =
    draft.providers.find((item) => item.id === draft.roles.generate.providerId)?.name ?? '生成角色'

  return (
    <div className="page settings-page">
      <div className="page-head">
        <h2>模型设置</h2>
        <div className="settings-actions">
          <button className="btn" onClick={reset} disabled={saving}>
            恢复默认
          </button>
          <button className="btn primary" onClick={save} disabled={saving}>
            {saving ? '保存中…' : '保存并生效'}
          </button>
        </div>
      </div>

      <div className="panel">
        <div className="section-title">运行模式</div>
        <div className="mode-switch">
          <button
            className={`mode-option ${draft.mode === 'mock' ? 'active' : ''}`}
            onClick={() => setDraft({ ...draft, mode: 'mock' })}
          >
            <strong>演示模式</strong>
            <span>规则生成产物，不调用外部模型，不产生费用</span>
          </button>
          <button
            className={`mode-option ${draft.mode === 'openai' ? 'active' : ''}`}
            onClick={() => setDraft({ ...draft, mode: 'openai' })}
          >
            <strong>真实模型</strong>
            <span>调用下面配置的供应商，产出由模型生成</span>
          </button>
        </div>
        <div className="settings-status">
          <Badge color={data.live ? 'green' : 'orange'}>
            {data.live ? '当前生效：真实模型' : '当前生效：演示模式'}
          </Badge>
          <span className="hint">
            配置{data.source === 'saved' ? '来自界面保存' : '来自环境变量（尚未在界面保存）'}
          </span>
        </div>
        {warnings.length > 0 && (
          <div className="notice-box warn" style={{ marginTop: 10 }}>
            {warnings.map((warning, index) => (
              <div key={index}>· {warning}</div>
            ))}
          </div>
        )}
      </div>

      <div className="panel">
        <div className="panel-head">
          <div className="section-title">供应商与密钥</div>
          <select defaultValue="" onChange={(event) => { addProvider(event.target.value); event.target.value = '' }}>
            <option value="" disabled>
              + 添加供应商
            </option>
            {data.presets.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.name}
              </option>
            ))}
          </select>
        </div>
        <p className="hint settings-hint">
          Key 存在本机数据库，接口只回传掩码。输入框留空表示不修改，点「清除」才会删除。
        </p>
        {draft.providers.map((provider) => (
          <ProviderCard
            key={provider.id}
            provider={provider}
            presets={data.presets}
            testModel={
              AGENT_ROLES.map((role) => draft.roles[role]).find(
                (item) => item.providerId === provider.id,
              )?.model ?? ''
            }
            canRemove={draft.providers.length > 1}
            onChange={(patch) => patchProvider(provider.id, patch)}
            onRemove={() => removeProvider(provider.id)}
            onTest={() => testProvider(provider)}
          />
        ))}
        <label className="mini settings-default-provider">
          默认供应商（角色没单独指定时使用）
          <select
            value={draft.defaultProviderId}
            onChange={(event) => setDraft({ ...draft, defaultProviderId: event.target.value })}
          >
            {draft.providers.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.name || provider.id}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="panel">
        <div className="section-title">每个功能由哪个模型负责</div>
        <p className="hint settings-hint">
          评审必须与生成用不同模型，否则模型会倾向于认可自己的产出；仲裁建议用最强的一档。
        </p>
        {AGENT_ROLES.map((role) => (
          <RoleRow
            key={role}
            role={role}
            assignment={draft.roles[role]}
            providers={draft.providers}
            onChange={(patch) => updateRole(role, patch)}
          />
        ))}
      </div>

      <div className="panel">
        <div className="section-title">按阶段覆盖生成模型</div>
        <p className="hint settings-hint">
          勾选后该阶段单独用指定模型，典型用法：编码实现换更强的模型，部署阶段换更便宜的。
        </p>
        {STAGES.map((stage) => (
          <StageRow
            key={stage}
            stage={stage}
            assignment={draft.stageOverrides[stage]}
            providers={draft.providers}
            generateProviderName={generateProviderName}
            onChange={(next) => updateStage(stage, next)}
          />
        ))}
      </div>

      <datalist id={MODEL_HINTS_ID}>
        {modelHints.map((model) => (
          <option key={model} value={model} />
        ))}
      </datalist>
    </div>
  )
}
