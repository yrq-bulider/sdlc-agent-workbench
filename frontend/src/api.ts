import type {
  ApiError,
  ArbitrationItem,
  ArbitrationResult,
  AutopilotDetail,
  AutopilotJob,
  ChangeRequest,
  CodeFile,
  CodeTree,
  CompletionPlan,
  Health,
  Intervention,
  ModelSettingsInput,
  ModelSettingsResponse,
  ModelTestResult,
  NegotiationItem,
  ProjectDetail,
  ProjectListItem,
  Question,
  RecheckResult,
  Run,
  Stage,
  StageDetail,
  StageKey,
  StageMaterial,
  StageMaterialDetail,
  ThreadDetail,
  ThreadSummary,
  TraceGraph,
  ArtifactDetail,
} from './types'

export class ApiRequestError extends Error {
  code: string
  details?: Record<string, unknown>
  status: number

  constructor(status: number, error: ApiError) {
    super(error.message)
    this.name = 'ApiRequestError'
    this.code = error.code
    this.details = error.details
    this.status = status
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  })
  if (!response.ok) {
    let error: ApiError = { code: 'UNKNOWN', message: `HTTP ${response.status}` }
    try {
      const body = (await response.json()) as { error?: ApiError }
      if (body.error) error = body.error
    } catch {
      // 非 JSON 错误体，保留默认
    }
    throw new ApiRequestError(response.status, error)
  }
  // 204 无响应体（如删除项目），不能直接 json()
  if (response.status === 204 || response.headers.get('content-length') === '0') {
    return undefined as T
  }
  return (await response.json()) as T
}

const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: 'POST', body: JSON.stringify(body ?? {}) })

export const api = {
  health: () => request<Health>('/api/health'),

  listProjects: () => request<{ items: ProjectListItem[] }>('/api/projects'),
  createProject: (body: {
    name: string
    oneLiner: string
    goals?: string[]
    constraints?: Record<string, unknown>
    glossary?: Record<string, string>
    anchorStage?: StageKey
  }) => post<ProjectDetail>('/api/projects', body),
  getProject: (id: string) => request<ProjectDetail>(`/api/projects/${id}`),
  deleteProject: (id: string) =>
    request<{ deleted: boolean }>(`/api/projects/${id}`, { method: 'DELETE' }),

  getStageDetail: (id: string, stage: StageKey) =>
    request<StageDetail>(`/api/projects/${id}/stages/${stage}`),
  runStage: (id: string, stage: StageKey, body?: { instruction?: string; reviewMode?: string }) =>
    post<{ run: Run; stage: Stage; stageDetail: StageDetail }>(
      `/api/projects/${id}/stages/${stage}/run`,
      body,
    ),
  approveStage: (id: string, stage: StageKey) =>
    post<{ stage: Stage; stageDetail: StageDetail }>(`/api/projects/${id}/stages/${stage}/approve`),
  confirmInferred: (id: string, stage: StageKey) =>
    post<{ stageKey: StageKey; confirmedAt: string; artifacts: ArtifactDetail[]; plan: CompletionPlan }>(
      `/api/projects/${id}/stages/${stage}/confirm-inferred`,
    ),

  /* ---------- 阶段材料 ---------- */
  listMaterials: (id: string, stage: StageKey) =>
    request<{ items: StageMaterial[] }>(`/api/projects/${id}/stages/${stage}/materials`),
  uploadMaterial: (
    id: string,
    stage: StageKey,
    body: { filename: string; mimeType?: string; text?: string; contentBase64?: string },
  ) => post<StageMaterialDetail>(`/api/projects/${id}/stages/${stage}/materials`, body),
  getMaterial: (materialId: string) => request<StageMaterialDetail>(`/api/materials/${materialId}`),
  deleteMaterial: (materialId: string) =>
    request<{ deleted: boolean }>(`/api/materials/${materialId}`, { method: 'DELETE' }),
  materialContentUrl: (materialId: string) => `/api/materials/${materialId}/content`,

  answerQuestion: (id: string, answer: string) =>
    post<{ question: Question; stageDetail: StageDetail }>(`/api/questions/${id}/answer`, { answer }),

  getTrace: (id: string) => request<TraceGraph>(`/api/projects/${id}/trace`),
  exportMarkdown: async (id: string): Promise<string> => {
    const response = await fetch(`/api/projects/${id}/export/markdown`)
    if (!response.ok) throw new Error(`导出失败：HTTP ${response.status}`)
    return response.text()
  },

  listChangeRequests: (id: string) =>
    request<{ items: ChangeRequest[] }>(`/api/projects/${id}/change-requests`),
  createChangeRequest: (id: string, description: string, reason?: string) =>
    post<ChangeRequest>(`/api/projects/${id}/change-requests`, { description, reason }),
  applyChangeRequest: (id: string) =>
    post<ChangeRequest>(`/api/change-requests/${id}/apply`),

  listThreads: (id: string, filter?: { stage?: string; type?: string }) => {
    const params = new URLSearchParams()
    if (filter?.stage) params.set('stage', filter.stage)
    if (filter?.type) params.set('type', filter.type)
    const qs = params.toString()
    return request<{ items: ThreadSummary[] }>(`/api/projects/${id}/dialogue${qs ? `?${qs}` : ''}`)
  },
  getThread: (id: string) => request<ThreadDetail>(`/api/threads/${id}`),

  listNegotiations: (id: string) =>
    request<{ items: NegotiationItem[] }>(`/api/projects/${id}/negotiations`),
  respondThread: (id: string) => post<NegotiationItem>(`/api/threads/${id}/respond`),
  confirmChange: (id: string, accept: boolean, comment?: string) =>
    post<ChangeRequest>(`/api/change-requests/${id}/confirm`, { accept, comment }),
  resolveThread: (id: string, verdict: string, comment?: string) =>
    post<{ thread: unknown }>(`/api/threads/${id}/resolve`, { verdict, comment }),

  listArbitrations: (id: string) =>
    request<{ items: ArbitrationItem[] }>(`/api/projects/${id}/arbitrations`),
  arbitrate: (threadId: string) =>
    post<ArbitrationResult>(`/api/threads/${threadId}/arbitrate`),
  confirmArbitration: (threadId: string, accept: boolean, comment?: string, verdict?: string) =>
    post<{ thread: unknown }>(`/api/threads/${threadId}/arbitration/confirm`, { accept, comment, verdict }),

  getPlan: (id: string) => request<CompletionPlan>(`/api/projects/${id}/plan`),

  createAutopilot: (id: string, body: {
    onBlocking?: 'pause' | 'assume' | 'skip'
    autoApprove?: boolean
    reviewMode?: 'off' | 'record' | 'full'
    targetStage?: StageKey
  }) => post<{ job: AutopilotJob }>(`/api/projects/${id}/autopilot`, body),
  listAutopilot: (id: string) =>
    request<{ items: AutopilotJob[] }>(`/api/projects/${id}/autopilot`),
  getAutopilot: (jobId: string) => request<AutopilotDetail>(`/api/autopilot/${jobId}`),
  autopilotAction: (jobId: string, action: 'run' | 'pause' | 'resume' | 'cancel' | 'retry') =>
    post<AutopilotDetail>(`/api/autopilot/${jobId}/${action}`),
  autopilotStep: (jobId: string) =>
    post<{ outcome: string }>(`/api/autopilot/${jobId}/step`),

  createIntervention: (id: string, body:
    | { kind: 'directive'; text: string }
    | { kind: 'add_constraint'; key: string; value: string }
    | { kind: 'force_skip'; stageKey: StageKey }) =>
    post<Intervention>(`/api/projects/${id}/interventions`, body),
  listInterventions: (id: string, status?: string) =>
    request<{ items: Intervention[] }>(
      `/api/projects/${id}/interventions${status ? `?status=${status}` : ''}`),

  getCode: (id: string) => request<CodeTree>(`/api/projects/${id}/code`),
  getCodeFile: (id: string, path: string) =>
    request<CodeFile>(`/api/projects/${id}/code/file?path=${encodeURIComponent(path)}`),
  recheckCode: (id: string) => post<RecheckResult>(`/api/projects/${id}/code/recheck`),

  getRun: (id: string) => request<Run>(`/api/runs/${id}`),

  /* ---------- 模型设置 ---------- */
  getModelSettings: () => request<ModelSettingsResponse>('/api/settings/models'),
  saveModelSettings: (body: ModelSettingsInput) =>
    request<ModelSettingsResponse>('/api/settings/models', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  resetModelSettings: () =>
    request<ModelSettingsResponse>('/api/settings/models', { method: 'DELETE' }),
  testModel: (body: { providerId?: string; baseURL?: string; apiKey?: string; model: string }) =>
    post<ModelTestResult>('/api/settings/models/test', body),
}
