export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  one_liner TEXT NOT NULL,
  goals_json TEXT NOT NULL DEFAULT '[]',
  constraints_json TEXT NOT NULL DEFAULT '{}',
  glossary_json TEXT NOT NULL DEFAULT '{}',
  entry_mode TEXT NOT NULL DEFAULT 'scratch',
  anchor_stage TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'not_started',
  order_index INTEGER NOT NULL,
  approved_at TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, key)
);

CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stage_key TEXT NOT NULL,
  key TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  current_version_id TEXT,
  inferred INTEGER NOT NULL DEFAULT 0,
  inferred_confirmed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, stage_key, key)
);

CREATE TABLE IF NOT EXISTS artifact_versions (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  blocks_json TEXT NOT NULL DEFAULT '[]',
  diagrams_json TEXT NOT NULL DEFAULT '[]',
  markdown TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT 'agent',
  change_summary TEXT NOT NULL DEFAULT '',
  base_version_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(artifact_id, version)
);

CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stage_key TEXT NOT NULL,
  text TEXT NOT NULL,
  why TEXT NOT NULL,
  blocking INTEGER NOT NULL DEFAULT 1,
  options_json TEXT NOT NULL DEFAULT '[]',
  default_answer TEXT,
  answer TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  answered_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_questions_project_stage_text
  ON questions(project_id, stage_key, text);
CREATE INDEX IF NOT EXISTS idx_questions_stage_status
  ON questions(project_id, stage_key, status, blocking);

CREATE TABLE IF NOT EXISTS trace_links (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stage_key TEXT NOT NULL,
  from_node TEXT NOT NULL,
  to_node TEXT NOT NULL,
  relation TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(project_id, stage_key, from_node, to_node, relation)
);

CREATE INDEX IF NOT EXISTS idx_trace_project ON trace_links(project_id);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stage_key TEXT NOT NULL,
  agent TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  model TEXT NOT NULL DEFAULT '',
  input_json TEXT NOT NULL DEFAULT '{}',
  output_json TEXT,
  error TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_runs_stage ON runs(project_id, stage_key, created_at);

CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stage_key TEXT NOT NULL,
  run_id TEXT NOT NULL,
  severity TEXT NOT NULL,
  message TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT '',
  suggestion TEXT NOT NULL DEFAULT '',
  resolved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reviews_stage ON reviews(project_id, stage_key);

CREATE TABLE IF NOT EXISTS change_requests (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  reason TEXT,
  impact_json TEXT,
  status TEXT NOT NULL DEFAULT 'analyzed',
  thread_id TEXT,
  -- manual=人工提出的变更；agent=下游阶段（如设计）在协商中提出的补充建议
  source TEXT NOT NULL DEFAULT 'manual',
  origin_stage TEXT,
  -- 需求 Agent 给出的补充草案（确认后才落到需求产物，ADR C2）
  response_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_changes_project ON change_requests(project_id, created_at);

-- 多智能体协作：对话线程、消息、Autopilot 作业、人工干预
-- 设计见 docs/architecture/agent-collaboration.md

CREATE TABLE IF NOT EXISTS dialogue_threads (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stage_key TEXT NOT NULL,
  -- 协商类线程：stage_key 是发起方（如 design），target_stage 是被要求补充的一方（如 requirements）
  target_stage TEXT,
  type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  round INTEGER NOT NULL DEFAULT 0,
  max_rounds INTEGER NOT NULL DEFAULT 2,
  subject TEXT NOT NULL DEFAULT '',
  artifact_id TEXT,
  summary TEXT NOT NULL DEFAULT '',
  summary_until_seq INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_threads_project_stage
  ON dialogue_threads(project_id, stage_key, created_at);

CREATE TABLE IF NOT EXISTS agent_messages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES dialogue_threads(id) ON DELETE CASCADE,
  stage_key TEXT NOT NULL,
  run_id TEXT,
  seq INTEGER NOT NULL,
  from_agent TEXT NOT NULL,
  to_agent TEXT NOT NULL,
  kind TEXT NOT NULL,
  round INTEGER NOT NULL DEFAULT 1,
  content TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  token_estimate INTEGER NOT NULL DEFAULT 0,
  in_window INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE(thread_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_messages_thread ON agent_messages(thread_id, seq);
CREATE INDEX IF NOT EXISTS idx_messages_project_stage
  ON agent_messages(project_id, stage_key, created_at);

CREATE TABLE IF NOT EXISTS autopilot_jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  entry_mode TEXT NOT NULL,
  anchor_stage TEXT,
  target_stage TEXT NOT NULL DEFAULT 'implementation',
  status TEXT NOT NULL DEFAULT 'queued',
  on_blocking TEXT NOT NULL DEFAULT 'pause',
  auto_approve INTEGER NOT NULL DEFAULT 1,
  review_mode TEXT NOT NULL DEFAULT 'full',
  blocked_reason TEXT,
  plan_json TEXT NOT NULL DEFAULT '[]',
  cursor INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_jobs_project ON autopilot_jobs(project_id, status);

CREATE TABLE IF NOT EXISTS autopilot_steps (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES autopilot_jobs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  stage_key TEXT NOT NULL,
  action TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  run_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT,
  UNIQUE(job_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_steps_job ON autopilot_steps(job_id, seq);

CREATE TABLE IF NOT EXISTS interventions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  job_id TEXT,
  stage_key TEXT,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  applied_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_interventions_project
  ON interventions(project_id, status, created_at);

-- 阶段材料：用户上传的时序图 / 需求草稿 / 接口文档 / 样例代码，作为该阶段的输入依据
CREATE TABLE IF NOT EXISTS stage_materials (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stage_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL DEFAULT 0,
  -- 二进制原始文件的相对路径；纯文本材料可以为空
  storage_path TEXT,
  text_content TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_materials_stage
  ON stage_materials(project_id, stage_key, created_at);

-- 应用级设置（模型路由等），单机本地工具，按 key 存 JSON
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;
