-- SmartPack KD PostgreSQL Initial Schema & RLS Policies (0001_init)
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Root tenant table (not RLS-scoped itself)
CREATE TABLE IF NOT EXISTS organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Users & Auth
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id),
  username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role_code TEXT NOT NULL CHECK (role_code IN ('BIZ_ADMIN', 'LOAD_PLANNER', 'PACK_ENG', 'OPERATOR')),
  allowed_brands TEXT[] NOT NULL DEFAULT ARRAY['GAC_AION', 'GAC_TRUMPCHI']::TEXT[],
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
  must_change_password BOOLEAN NOT NULL DEFAULT TRUE,
  external_sso_sub TEXT,
  last_login_at TIMESTAMPTZ,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, username)
);

CREATE TABLE IF NOT EXISTS auth_refresh_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. System Thresholds & Audit
CREATE TABLE IF NOT EXISTS system_thresholds (
  organization_id UUID PRIMARY KEY REFERENCES organizations(id),
  max_pallets_per_solve INT NOT NULL DEFAULT 300,
  solve_timeout_sec INT NOT NULL DEFAULT 30,
  max_csv_file_mb INT NOT NULL DEFAULT 5,
  max_csv_rows INT NOT NULL DEFAULT 1000,
  max_plan_versions INT NOT NULL DEFAULT 20,
  version INT NOT NULL DEFAULT 1,
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id),
  actor_user_id UUID,
  actor_username TEXT NOT NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  summary TEXT NOT NULL,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Master Data & Rules
CREATE TABLE IF NOT EXISTS container_type_specs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id),
  code TEXT NOT NULL,
  spec_json JSONB NOT NULL,
  version INT NOT NULL DEFAULT 1,
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, code)
);

CREATE TABLE IF NOT EXISTS part_loading_attrs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id),
  part_no TEXT NOT NULL,
  brand_code TEXT NOT NULL,
  attr_json JSONB NOT NULL,
  version INT NOT NULL DEFAULT 1,
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, part_no)
);

CREATE TABLE IF NOT EXISTS ocean_dest_rules (
  id TEXT PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id),
  dest_country TEXT NOT NULL,
  shipping_line TEXT NOT NULL,
  container_code TEXT NOT NULL,
  rule_json JSONB NOT NULL,
  version INT NOT NULL DEFAULT 1,
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS org_rule_configs (
  organization_id UUID PRIMARY KEY REFERENCES organizations(id),
  loading_rule_json JSONB NOT NULL,
  repack_config_json JSONB NOT NULL,
  version INT NOT NULL DEFAULT 1,
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. KD Orders, Items & Loading Units
CREATE TABLE IF NOT EXISTS kd_orders (
  id TEXT PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id),
  order_no TEXT NOT NULL,
  order_batch_no TEXT NOT NULL,
  prod_batch_no TEXT NOT NULL,
  ship_batch_no TEXT NOT NULL,
  brand_code TEXT NOT NULL,
  kd_mode TEXT NOT NULL,
  dest_country TEXT NOT NULL,
  dest_country_name TEXT NOT NULL,
  shipping_line TEXT NOT NULL,
  vehicle_model TEXT NOT NULL,
  set_qty INT NOT NULL,
  etd_date TEXT NOT NULL,
  plan_status TEXT NOT NULL DEFAULT 'UNPLANNED',
  version INT NOT NULL DEFAULT 1,
  created_by UUID,
  updated_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, order_no)
);

CREATE TABLE IF NOT EXISTS kd_order_items (
  id TEXT PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id),
  order_id TEXT NOT NULL REFERENCES kd_orders(id) ON DELETE CASCADE,
  brand_code TEXT NOT NULL,
  line_no TEXT NOT NULL,
  part_no TEXT NOT NULL,
  part_name TEXT NOT NULL,
  req_qty INT NOT NULL,
  packed_qty INT NOT NULL DEFAULT 0,
  pallet_no TEXT,
  loading_unit_id TEXT,
  with_rack_flag BOOLEAN NOT NULL DEFAULT FALSE,
  bearing_level TEXT NOT NULL,
  is_hazmat BOOLEAN NOT NULL DEFAULT FALSE,
  hazmat_class TEXT,
  plan_status TEXT NOT NULL DEFAULT 'UNPLANNED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS loading_units (
  id TEXT PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id),
  order_id TEXT NOT NULL REFERENCES kd_orders(id) ON DELETE CASCADE,
  order_no TEXT NOT NULL,
  brand_code TEXT NOT NULL,
  unit_code TEXT NOT NULL,
  unit_name TEXT NOT NULL,
  part_summary TEXT NOT NULL,
  length_mm INT NOT NULL,
  width_mm INT NOT NULL,
  height_mm INT NOT NULL,
  gross_weight_kg DOUBLE PRECISION NOT NULL,
  bearing_level TEXT NOT NULL,
  bearing_source TEXT NOT NULL DEFAULT 'DERIVED',
  max_load_on_top_kg DOUBLE PRECISION,
  allow_yaw_90 BOOLEAN NOT NULL DEFAULT TRUE,
  allow_side_lying BOOLEAN NOT NULL DEFAULT FALSE,
  load_priority INT NOT NULL DEFAULT 1,
  is_hazmat BOOLEAN NOT NULL DEFAULT FALSE,
  hazmat_class TEXT,
  un_number TEXT,
  is_irregular BOOLEAN NOT NULL DEFAULT FALSE,
  plan_status TEXT NOT NULL DEFAULT 'UNPLANNED',
  current_plan_id TEXT,
  current_container_id TEXT,
  version INT NOT NULL DEFAULT 1,
  updated_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Solve Tasks, Plans & Plan Versions
CREATE TABLE IF NOT EXISTS solve_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id),
  task_no TEXT NOT NULL,
  brand_code TEXT NOT NULL,
  order_ids TEXT[] NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED', 'TIMEOUT')),
  strategy_json JSONB NOT NULL,
  error_message TEXT,
  created_by UUID,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS loading_plans (
  id TEXT PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id),
  plan_no TEXT NOT NULL,
  task_no TEXT NOT NULL,
  brand_code TEXT NOT NULL,
  kd_mode TEXT NOT NULL,
  dest_country TEXT NOT NULL,
  order_ids TEXT[] NOT NULL,
  order_nos TEXT[] NOT NULL,
  candidate_idx INT NOT NULL,
  strategy_code TEXT NOT NULL,
  strategy_label TEXT NOT NULL,
  is_recommended BOOLEAN NOT NULL DEFAULT FALSE,
  veto_flag BOOLEAN NOT NULL DEFAULT FALSE,
  veto_reason TEXT,
  plan_status TEXT NOT NULL,
  total_containers INT NOT NULL,
  total_teu DOUBLE PRECISION NOT NULL,
  weighted_load_pct DOUBLE PRECISION NOT NULL,
  min_ctn_load_pct DOUBLE PRECISION NOT NULL,
  total_cargo_kg DOUBLE PRECISION NOT NULL,
  unplaced_count INT NOT NULL DEFAULT 0,
  unplaced_unit_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  containers_json JSONB NOT NULL,
  rule_hits_json JSONB NOT NULL,
  strategy_snapshot_json JSONB NOT NULL,
  current_version_no INT NOT NULL DEFAULT 1,
  version INT NOT NULL DEFAULT 1,
  created_by UUID,
  updated_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS loading_plan_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id),
  plan_id TEXT NOT NULL REFERENCES loading_plans(id) ON DELETE CASCADE,
  brand_code TEXT NOT NULL,
  version_no INT NOT NULL,
  change_type TEXT NOT NULL CHECK (change_type IN ('INITIAL_SOLVE', 'EDIT_3D', 'REPACK', 'ROLLBACK', 'SELECT', 'VOID')),
  change_summary TEXT NOT NULL,
  metrics_json JSONB NOT NULL,
  containers_json JSONB NOT NULL,
  unplaced_unit_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  created_by UUID,
  created_by_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (plan_id, version_no)
);

-- 7. Integration Logs & Actuals
CREATE TABLE IF NOT EXISTS inbound_logs (
  id TEXT PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id),
  brand_code TEXT NOT NULL,
  trace_id TEXT NOT NULL,
  source_sys TEXT NOT NULL,
  biz_type TEXT NOT NULL,
  order_no TEXT NOT NULL,
  process_status TEXT NOT NULL,
  summary TEXT NOT NULL,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  received_time TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS esb_outbound_logs (
  id TEXT PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id),
  brand_code TEXT NOT NULL,
  trace_id TEXT NOT NULL,
  biz_type TEXT NOT NULL,
  biz_ref_no TEXT NOT NULL,
  send_status TEXT NOT NULL,
  summary TEXT NOT NULL,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  create_time TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS actual_loading_records (
  id TEXT PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id),
  brand_code TEXT NOT NULL,
  virtual_ctn_no TEXT NOT NULL,
  real_ctn_no TEXT NOT NULL,
  container_code TEXT NOT NULL,
  planned_load_pct DOUBLE PRECISION NOT NULL,
  actual_load_pct DOUBLE PRECISION NOT NULL,
  diff_reason_code TEXT NOT NULL,
  diff_note TEXT NOT NULL DEFAULT '',
  created_by UUID,
  recalc_time TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Helpful Indexes
CREATE INDEX IF NOT EXISTS idx_kd_orders_org_brand ON kd_orders (organization_id, brand_code);
CREATE INDEX IF NOT EXISTS idx_kd_order_items_order ON kd_order_items (order_id);
CREATE INDEX IF NOT EXISTS idx_loading_units_order ON loading_units (order_id);
CREATE INDEX IF NOT EXISTS idx_loading_units_org_brand ON loading_units (organization_id, brand_code);
CREATE INDEX IF NOT EXISTS idx_loading_plans_org_brand ON loading_plans (organization_id, brand_code);
CREATE INDEX IF NOT EXISTS idx_loading_plan_versions_plan ON loading_plan_versions (plan_id, version_no);
CREATE INDEX IF NOT EXISTS idx_audit_logs_org_created ON audit_logs (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_solve_tasks_org_status ON solve_tasks (organization_id, status);

-- Enable & Force Row-Level Security on all 17 tenant-scoped tables
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_users ON users
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE auth_refresh_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_refresh_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_auth_refresh_tokens ON auth_refresh_tokens
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE system_thresholds ENABLE ROW LEVEL SECURITY;
ALTER TABLE system_thresholds FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_system_thresholds ON system_thresholds
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_audit_logs ON audit_logs
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE container_type_specs ENABLE ROW LEVEL SECURITY;
ALTER TABLE container_type_specs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_container_type_specs ON container_type_specs
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE part_loading_attrs ENABLE ROW LEVEL SECURITY;
ALTER TABLE part_loading_attrs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_part_loading_attrs ON part_loading_attrs
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE ocean_dest_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE ocean_dest_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_ocean_dest_rules ON ocean_dest_rules
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE org_rule_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_rule_configs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_org_rule_configs ON org_rule_configs
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE kd_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE kd_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_kd_orders ON kd_orders
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE kd_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE kd_order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_kd_order_items ON kd_order_items
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE loading_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE loading_units FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_loading_units ON loading_units
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE solve_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE solve_tasks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_solve_tasks ON solve_tasks
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE loading_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE loading_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_loading_plans ON loading_plans
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE loading_plan_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE loading_plan_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_loading_plan_versions ON loading_plan_versions
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE inbound_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE inbound_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_inbound_logs ON inbound_logs
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE esb_outbound_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE esb_outbound_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_esb_outbound_logs ON esb_outbound_logs
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE actual_loading_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE actual_loading_records FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_actual_loading_records ON actual_loading_records
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

-- Grant DML privileges to non-superuser runtime role smartpack_app when present
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'smartpack_app') THEN
    GRANT USAGE ON SCHEMA public TO smartpack_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO smartpack_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO smartpack_app;
  END IF;
END $$;
