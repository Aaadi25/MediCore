-- MediCore core clinical schema. Synthetic data only.
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE tenants (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL UNIQUE);
CREATE TABLE departments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id), name text NOT NULL, UNIQUE (tenant_id, name));

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('patient','receptionist','doctor','nurse','lab_tech','billing','admin')),
  full_name text NOT NULL,
  department_id uuid REFERENCES departments(id),
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX users_tenant_role_idx ON users (tenant_id, role);

CREATE TABLE refresh_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  family uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refresh_tokens_family_idx ON refresh_tokens (family);

CREATE TABLE patients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid UNIQUE REFERENCES users(id),
  mrn text NOT NULL UNIQUE,
  full_name text NOT NULL,
  dob date NOT NULL CHECK (dob <= current_date),
  sex text NOT NULL CHECK (sex IN ('female','male','other','unknown')),
  phone text, email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX patients_tenant_name_idx ON patients (tenant_id, full_name);

-- explicit care relationship (nurse/doctor assigned to patient)
CREATE TABLE care_team (patient_id uuid REFERENCES patients(id) ON DELETE CASCADE, user_id uuid REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY (patient_id, user_id));

CREATE TABLE provider_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doctor_id uuid NOT NULL REFERENCES users(id),
  weekday smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time time NOT NULL, end_time time NOT NULL CHECK (end_time > start_time),
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  UNIQUE (doctor_id, weekday, start_time)
);

CREATE TABLE appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  patient_id uuid NOT NULL REFERENCES patients(id),
  doctor_id uuid NOT NULL REFERENCES users(id),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','checked_in','completed','cancelled','no_show')),
  reason text,
  idempotency_key text UNIQUE,
  created_by uuid NOT NULL REFERENCES users(id),
  cancelled_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '4 hours'),
  -- CAPSTONE: the database itself forbids overlapping active appointments for one doctor (race-proof)
  CONSTRAINT no_doctor_overlap EXCLUDE USING gist (doctor_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&) WHERE (status IN ('booked','checked_in')),
  CONSTRAINT no_patient_overlap EXCLUDE USING gist (patient_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&) WHERE (status IN ('booked','checked_in'))
);
CREATE INDEX appointments_doctor_time_idx ON appointments (doctor_id, starts_at);
CREATE INDEX appointments_patient_idx ON appointments (patient_id, starts_at);

CREATE TABLE waitlist (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL REFERENCES patients(id),
  doctor_id uuid NOT NULL REFERENCES users(id),
  preferred_date date NOT NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','offered','booked','expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (patient_id, doctor_id, preferred_date)
);

CREATE TABLE encounters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  patient_id uuid NOT NULL REFERENCES patients(id),
  doctor_id uuid NOT NULL REFERENCES users(id),
  appointment_id uuid UNIQUE REFERENCES appointments(id),
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','in_progress','finished','cancelled')),
  started_at timestamptz, ended_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ended_at IS NULL OR started_at IS NULL OR ended_at >= started_at)
);
CREATE INDEX encounters_patient_idx ON encounters (patient_id);

CREATE TABLE diagnoses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  encounter_id uuid NOT NULL REFERENCES encounters(id),
  patient_id uuid NOT NULL REFERENCES patients(id),
  code text NOT NULL, description text NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE prescriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  encounter_id uuid NOT NULL REFERENCES encounters(id),
  patient_id uuid NOT NULL REFERENCES patients(id),
  prescriber_id uuid NOT NULL REFERENCES users(id),
  drug text NOT NULL, dose text NOT NULL, frequency text NOT NULL,
  duration_days int NOT NULL CHECK (duration_days BETWEEN 1 AND 365),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active','dispensed','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE lab_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  encounter_id uuid NOT NULL REFERENCES encounters(id),
  patient_id uuid NOT NULL REFERENCES patients(id),
  ordered_by uuid NOT NULL REFERENCES users(id),
  test_code text NOT NULL,
  status text NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered','collected','resulted','cancelled')),
  ordered_at timestamptz NOT NULL DEFAULT now(), collected_at timestamptz, resulted_at timestamptz
);
CREATE INDEX lab_orders_status_idx ON lab_orders (status, ordered_at);

CREATE TABLE lab_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_order_id uuid NOT NULL UNIQUE REFERENCES lab_orders(id),
  patient_id uuid NOT NULL REFERENCES patients(id),
  value numeric NOT NULL, unit text NOT NULL,
  ref_low numeric, ref_high numeric,
  flag text CHECK (flag IN ('low','normal','high')),
  recorded_by uuid NOT NULL REFERENCES users(id),
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  patient_id uuid NOT NULL REFERENCES patients(id),
  encounter_id uuid REFERENCES encounters(id),
  amount_cents int NOT NULL CHECK (amount_cents >= 0),
  status text NOT NULL DEFAULT 'issued' CHECK (status IN ('draft','issued','paid','void')),
  idempotency_key text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES invoices(id),
  amount_cents int NOT NULL CHECK (amount_cents > 0),
  method text NOT NULL DEFAULT 'sandbox',
  idempotency_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL REFERENCES patients(id),
  scope text NOT NULL CHECK (scope IN ('treatment','data_sharing','ai_processing','notifications')),
  status text NOT NULL CHECK (status IN ('granted','revoked')),
  recorded_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp() -- clock time, so two changes in one tx stay ordered
);
-- latest row per (patient, scope) is the effective consent (history is preserved)
CREATE INDEX consents_lookup_idx ON consents (patient_id, scope, created_at DESC);

CREATE TABLE audit_logs (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  tenant_id uuid,
  actor_id uuid, actor_role text,
  action text NOT NULL,
  resource_type text NOT NULL, resource_id text,
  patient_id uuid,
  decision text NOT NULL CHECK (decision IN ('allow','deny')),
  reason text,
  request_id text, ip text
);
CREATE INDEX audit_patient_idx ON audit_logs (patient_id, at DESC);
CREATE INDEX audit_actor_idx ON audit_logs (actor_id, at DESC);
-- audit is append-only
CREATE FUNCTION audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit_logs is append-only'; END $$;
CREATE TRIGGER audit_no_update BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION audit_immutable();

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL CHECK (channel IN ('email','sms')),
  to_addr text NOT NULL, template text NOT NULL, payload jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed')),
  attempts int NOT NULL DEFAULT 0, last_error text,
  idempotency_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz
);
CREATE TABLE failed_jobs (id bigserial PRIMARY KEY, queue text NOT NULL, job_id text, payload jsonb, error text, created_at timestamptz NOT NULL DEFAULT now(), recovered_at timestamptz);

-- AI-ready retrieval (A03-AI). Embedding stored as real[]; pgvector column added in 002 when available.
CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  patient_id uuid REFERENCES patients(id),
  source_type text NOT NULL, source_id text NOT NULL,
  title text NOT NULL, body text NOT NULL,
  access_roles text[] NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','deleted')),
  content_hash text NOT NULL,
  retention_until date,
  version int NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_type, source_id)
);
CREATE TABLE doc_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL, patient_id uuid, access_roles text[] NOT NULL,
  chunk_index int NOT NULL, content text NOT NULL,
  embedding real[] NOT NULL, embedding_version text NOT NULL,
  UNIQUE (document_id, chunk_index)
);
CREATE INDEX doc_chunks_scope_idx ON doc_chunks (tenant_id, patient_id);

CREATE TABLE ai_requests (
  id bigserial PRIMARY KEY, request_id text, user_id uuid, feature text NOT NULL,
  prompt_version text, provider text, model text, status text NOT NULL,
  latency_ms int, tokens_in int, tokens_out int, error_code text,
  feedback smallint, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE agent_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id), kind text NOT NULL,
  state jsonb NOT NULL, node text NOT NULL, steps int NOT NULL DEFAULT 0,
  status text NOT NULL CHECK (status IN ('running','awaiting_approval','succeeded','failed','escalated','rejected')),
  idempotency_key text UNIQUE,
  approved_by uuid REFERENCES users(id), approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
