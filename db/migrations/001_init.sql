CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner','viewer')),
  disabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE repositories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  source_type text NOT NULL CHECK (source_type IN ('sample','path','git')),
  source_ref text NOT NULL,
  token_env text,
  status text NOT NULL CHECK (status IN ('awaiting_approval','importing','ready','failed')),
  error text,
  default_branch text,
  head_commit text,
  synced_at timestamptz,
  test_cmd text NOT NULL,
  bench_cmd text NOT NULL,
  profile_cmd text,
  suite_paths text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, name)
);

CREATE TABLE benchmark_suites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repository_id uuid NOT NULL REFERENCES repositories(id),
  suite_hash text NOT NULL,
  command text NOT NULL,
  paths text[] NOT NULL,
  first_commit text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repository_id, suite_hash, command)
);

CREATE TABLE execution_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  image text NOT NULL,
  memory_mb int NOT NULL CHECK (memory_mb BETWEEN 32 AND 65536),
  cpus numeric NOT NULL CHECK (cpus > 0 AND cpus <= 64),
  pids int NOT NULL CHECK (pids BETWEEN 8 AND 4096),
  tmpfs_mb int NOT NULL CHECK (tmpfs_mb BETWEEN 1 AND 20480),
  timeout_s int NOT NULL CHECK (timeout_s BETWEEN 1 AND 86400),
  network text NOT NULL DEFAULT 'none' CHECK (network = 'none'),
  UNIQUE (org_id, name)
);

CREATE TABLE provider_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('builtin','openai_compatible')),
  base_url text,
  model text NOT NULL,
  api_key_env text,
  allow_repository_content boolean NOT NULL DEFAULT false,
  max_input_chars int NOT NULL DEFAULT 120000 CHECK (max_input_chars BETWEEN 4000 AND 4000000),
  check_status text CHECK (check_status IN ('requested','running','ok','failed')),
  check_message text,
  checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, name)
);

CREATE TABLE agent_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  role text NOT NULL,
  name text NOT NULL,
  provider_id uuid NOT NULL REFERENCES provider_configs(id),
  system_prompt text NOT NULL,
  version int NOT NULL DEFAULT 1,
  permissions text[] NOT NULL,
  token_budget int NOT NULL DEFAULT 200000,
  UNIQUE (org_id, role)
);

CREATE SEQUENCE mission_number;
CREATE TABLE missions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number int NOT NULL DEFAULT nextval('mission_number') UNIQUE,
  org_id uuid NOT NULL REFERENCES organizations(id),
  title text NOT NULL,
  objective text NOT NULL,
  outcome text NOT NULL DEFAULT '',
  repository_id uuid NOT NULL REFERENCES repositories(id),
  execution_profile_id uuid NOT NULL REFERENCES execution_profiles(id),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN
    ('draft','planning','awaiting_approval','researching','implementing','testing','evaluating',
     'checkpointing','continuing','completed','paused','blocked','failed','cancelled')),
  resume_status text,
  status_reason text,
  target_reached boolean NOT NULL DEFAULT false,
  metric jsonb NOT NULL,
  constraints jsonb NOT NULL,
  budget jsonb NOT NULL,
  trials int NOT NULL DEFAULT 10 CHECK (trials BETWEEN 3 AND 200),
  warmups int NOT NULL DEFAULT 1 CHECK (warmups BETWEEN 0 AND 50),
  approval_policy jsonb NOT NULL,
  plan jsonb,
  baseline_commit text,
  tip_commit text,
  iteration int NOT NULL DEFAULT 0,
  archived boolean NOT NULL DEFAULT false,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE acceptance_criteria (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mission_id uuid NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('metric_ratio','correctness','human_review')),
  description text NOT NULL,
  target numeric,
  mandatory boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','passed','failed')),
  evidence jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE hypotheses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mission_id uuid NOT NULL REFERENCES missions(id),
  ref text,
  statement text NOT NULL,
  rationale text NOT NULL DEFAULT '',
  prediction text NOT NULL DEFAULT '',
  impact numeric NOT NULL DEFAULT 0.5,
  confidence numeric NOT NULL DEFAULT 0.5,
  cost numeric NOT NULL DEFAULT 0.5,
  risk numeric NOT NULL DEFAULT 0.5,
  priority int NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','testing','accepted','rejected','inconclusive')),
  author text NOT NULL,
  proposed_files jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (mission_id, ref)
);

CREATE SEQUENCE experiment_number;
CREATE TABLE experiments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number int NOT NULL DEFAULT nextval('experiment_number') UNIQUE,
  mission_id uuid NOT NULL REFERENCES missions(id),
  hypothesis_id uuid REFERENCES hypotheses(id),
  question text NOT NULL,
  independent_variable text NOT NULL,
  baseline_commit text NOT NULL,
  parent_commit text NOT NULL,
  candidate_commit text,
  branch text,
  trials int NOT NULL,
  warmups int NOT NULL,
  metric jsonb NOT NULL,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','running','awaiting_approval','decided','rolled_back')),
  decision text CHECK (decision IN ('accepted','rejected','inconclusive')),
  decision_reason text,
  comparison jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mission_id uuid NOT NULL REFERENCES missions(id),
  seq bigserial,
  kind text NOT NULL,
  title text NOT NULL,
  role text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','verified','failed','skipped','cancelled')),
  priority numeric NOT NULL DEFAULT 0,
  iteration int NOT NULL DEFAULT 0,
  hypothesis_id uuid REFERENCES hypotheses(id),
  experiment_id uuid REFERENCES experiments(id),
  input jsonb NOT NULL DEFAULT '{}',
  acceptance text NOT NULL DEFAULT '',
  idempotent boolean NOT NULL DEFAULT true,
  attempts int NOT NULL DEFAULT 0,
  max_attempts int NOT NULL DEFAULT 3,
  lease_token uuid,
  lease_expires_at timestamptz,
  worker_id text,
  result jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);
CREATE INDEX tasks_queue ON tasks (status, mission_id);

CREATE TABLE task_dependencies (
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, depends_on)
);

CREATE TABLE task_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES tasks(id),
  attempt int NOT NULL,
  worker_id text NOT NULL,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','succeeded','failed','interrupted')),
  error text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE TABLE agent_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mission_id uuid NOT NULL REFERENCES missions(id),
  task_id uuid REFERENCES tasks(id),
  agent_id uuid NOT NULL REFERENCES agent_profiles(id),
  role text NOT NULL,
  provider_kind text NOT NULL,
  model text NOT NULL,
  prompt_version int NOT NULL,
  input_sha256 text NOT NULL,
  output jsonb,
  tokens_in int NOT NULL DEFAULT 0,
  tokens_out int NOT NULL DEFAULT 0,
  duration_ms int NOT NULL,
  status text NOT NULL CHECK (status IN ('succeeded','failed')),
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE SEQUENCE run_number;
CREATE TABLE experiment_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number int NOT NULL DEFAULT nextval('run_number') UNIQUE,
  mission_id uuid NOT NULL REFERENCES missions(id),
  experiment_id uuid REFERENCES experiments(id),
  task_id uuid REFERENCES tasks(id),
  variant text NOT NULL CHECK (variant IN ('baseline','parent','candidate')),
  kind text NOT NULL CHECK (kind IN ('test','benchmark','profile')),
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','succeeded','failed','timeout','cancelled','interrupted')),
  commit_sha text NOT NULL,
  dirty_sha256 text,
  command text NOT NULL,
  image text NOT NULL,
  image_digest text,
  environment jsonb,
  env_fingerprint text,
  suite_hash text,
  config jsonb NOT NULL,
  seed int NOT NULL DEFAULT 0,
  exit_code int,
  usage jsonb,
  correctness text CHECK (correctness IN ('passed','failed')),
  error text,
  cancel_requested boolean NOT NULL DEFAULT false,
  log_tail text NOT NULL DEFAULT '',
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  duration_ms int
);
CREATE INDEX runs_mission ON experiment_runs (mission_id, number DESC);

CREATE TABLE benchmark_results (
  id bigserial PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES experiment_runs(id),
  metric text NOT NULL,
  unit text NOT NULL,
  trial int NOT NULL,
  value double precision NOT NULL,
  warmup boolean NOT NULL,
  UNIQUE (run_id, metric, trial)
);

CREATE TABLE run_annotations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES experiment_runs(id),
  author text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE artifacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mission_id uuid NOT NULL REFERENCES missions(id),
  run_id uuid REFERENCES experiment_runs(id),
  task_id uuid REFERENCES tasks(id),
  kind text NOT NULL,
  name text NOT NULL,
  sha256 text NOT NULL,
  size int NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE research_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mission_id uuid NOT NULL REFERENCES missions(id),
  kind text NOT NULL CHECK (kind IN ('repository_file','url')),
  url text NOT NULL,
  title text NOT NULL,
  content_sha256 text NOT NULL DEFAULT '',
  trust text NOT NULL,
  added_by text NOT NULL,
  retrieved_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (mission_id, url, content_sha256)
);

CREATE TABLE research_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mission_id uuid NOT NULL REFERENCES missions(id),
  kind text NOT NULL CHECK (kind IN ('claim','question','note')),
  body text NOT NULL,
  basis text NOT NULL CHECK (basis IN ('measured','inferred','user')),
  source_id uuid REFERENCES research_sources(id),
  run_id uuid REFERENCES experiment_runs(id),
  author text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memory_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mission_id uuid NOT NULL REFERENCES missions(id),
  kind text NOT NULL CHECK (kind IN ('summary','decision','finding','failed_approach','procedure')),
  title text NOT NULL,
  body text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}',
  author text NOT NULL,
  supersedes_id uuid REFERENCES memory_entries(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE evaluations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mission_id uuid NOT NULL REFERENCES missions(id),
  experiment_id uuid REFERENCES experiments(id),
  verdict text NOT NULL,
  findings jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE checkpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mission_id uuid NOT NULL REFERENCES missions(id),
  version int NOT NULL,
  schema_version int NOT NULL,
  snapshot jsonb NOT NULL,
  sha256 text NOT NULL,
  summary text NOT NULL,
  reason text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (mission_id, version)
);

CREATE TABLE approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  mission_id uuid REFERENCES missions(id),
  repository_id uuid REFERENCES repositories(id),
  experiment_id uuid REFERENCES experiments(id),
  kind text NOT NULL CHECK (kind IN ('plan','code_change','final_review','repository_import')),
  title text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','withdrawn')),
  note text,
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE events (
  id bigserial PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES organizations(id),
  mission_id uuid REFERENCES missions(id),
  type text NOT NULL,
  actor text NOT NULL,
  message text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_mission ON events (mission_id, id DESC);
CREATE INDEX events_org ON events (org_id, id DESC);

CREATE TABLE workers (
  id text PRIMARY KEY,
  hostname text NOT NULL,
  info jsonb NOT NULL DEFAULT '{}',
  started_at timestamptz NOT NULL DEFAULT now(),
  heartbeat_at timestamptz NOT NULL DEFAULT now()
);

-- History is protected in the database, not only in application code.
CREATE FUNCTION reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['events','artifacts','benchmark_results','checkpoints','evaluations','memory_entries','run_annotations','agent_sessions'] LOOP
    EXECUTE format('CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION reject_change()', t);
  END LOOP;
END $$;

CREATE FUNCTION freeze_finished_run() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status <> 'running' THEN
    RAISE EXCEPTION 'run % is finished and immutable', OLD.number USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER freeze_finished_run BEFORE UPDATE OR DELETE ON experiment_runs
  FOR EACH ROW EXECUTE FUNCTION freeze_finished_run();

CREATE FUNCTION results_need_running_run() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT status FROM experiment_runs WHERE id = NEW.run_id) <> 'running' THEN
    RAISE EXCEPTION 'results can only be recorded while the run is open' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER results_need_running_run BEFORE INSERT ON benchmark_results
  FOR EACH ROW EXECUTE FUNCTION results_need_running_run();

CREATE FUNCTION notify_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('aegis_events', NEW.id::text);
  RETURN NEW;
END $$;
CREATE TRIGGER notify_event AFTER INSERT ON events FOR EACH ROW EXECUTE FUNCTION notify_event();
