-- CareGrid EHR — security foundation:
--   1. Row-Level Security for tenant isolation
--   2. Least-privilege grants for the runtime role (caregrid_app)
--   3. Append-only, hash-chained audit log
--   4. No hard deletes + history capture for clinical data
--
-- Runtime contract: the API connects as caregrid_app (NOSUPERUSER, NOBYPASSRLS, not table owner)
-- and, inside every transaction, sets:
--   app.user_id      authenticated user (uuid)
--   app.org_id       active organization (uuid)          -- tenant scope
--   app.facility_id  active facility (uuid, optional)
--   app.platform     'on' for Super Admin platform-scope operations (non-PHI tables only)
--   app.authn        'on' only inside the authentication service (login / session lookup)
-- with set_config(..., true) so values are transaction-local and cannot leak across pooled
-- connections.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'caregrid_app') THEN
    RAISE EXCEPTION 'Role caregrid_app must exist before migrating (see infra/docker/postgres/init.sql)';
  END IF;
END $$;

-- ───────────────────────── Context helpers ─────────────────────────

CREATE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE FUNCTION app_org_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;

CREATE FUNCTION app_facility_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.facility_id', true), '')::uuid $$;

CREATE FUNCTION app_is_platform() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT coalesce(current_setting('app.platform', true), '') = 'on' $$;

CREATE FUNCTION app_is_authn() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT coalesce(current_setting('app.authn', true), '') = 'on' $$;

-- Organizations the current user holds an active role in (drives the facility switcher).
-- SECURITY DEFINER so it can be used inside other tables' policies without recursive RLS.
CREATE FUNCTION app_user_org_ids() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public AS
$$ SELECT DISTINCT organization_id FROM role_assignments
   WHERE user_id = app_user_id() AND revoked_at IS NULL $$;

-- ───────────────────────── Grants ─────────────────────────

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO caregrid_app;

-- No DELETE anywhere: records are soft-deleted, revoked or ended, never removed.
GRANT SELECT, INSERT, UPDATE ON
  organizations, facilities, departments, users, role_assignments, mfa_factors,
  mfa_recovery_codes, login_challenges, sessions, patients, care_relationships,
  break_glass_events, compliance_alerts
TO caregrid_app;

-- Audit log: append and read only.
GRANT SELECT, INSERT ON audit_events TO caregrid_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO caregrid_app;
GRANT EXECUTE ON FUNCTION app_user_id(), app_org_id(), app_facility_id(), app_is_platform(),
  app_is_authn(), app_user_org_ids() TO caregrid_app;

-- ───────────────────────── Row-Level Security ─────────────────────────

ALTER TABLE organizations       ENABLE ROW LEVEL SECURITY;
ALTER TABLE facilities          ENABLE ROW LEVEL SECURITY;
ALTER TABLE departments         ENABLE ROW LEVEL SECURITY;
ALTER TABLE users               ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_assignments    ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfa_factors         ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfa_recovery_codes  ENABLE ROW LEVEL SECURITY;
ALTER TABLE login_challenges    ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions            ENABLE ROW LEVEL SECURITY;
ALTER TABLE patients            ENABLE ROW LEVEL SECURITY;
ALTER TABLE care_relationships  ENABLE ROW LEVEL SECURITY;
ALTER TABLE break_glass_events  ENABLE ROW LEVEL SECURITY;
ALTER TABLE compliance_alerts   ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events        ENABLE ROW LEVEL SECURITY;

-- Organizations: Super Admin manages them at platform scope (no PHI here); members see their own.
CREATE POLICY org_select ON organizations FOR SELECT TO caregrid_app
  USING (app_is_platform() OR id = app_org_id() OR id IN (SELECT app_user_org_ids()));
CREATE POLICY org_insert ON organizations FOR INSERT TO caregrid_app
  WITH CHECK (app_is_platform());
CREATE POLICY org_update ON organizations FOR UPDATE TO caregrid_app
  USING (app_is_platform() OR id = app_org_id()) WITH CHECK (app_is_platform() OR id = app_org_id());

-- Facilities & departments: organizational structure, not PHI.
CREATE POLICY facility_rw ON facilities FOR ALL TO caregrid_app
  USING (app_is_platform() OR organization_id = app_org_id())
  WITH CHECK (app_is_platform() OR organization_id = app_org_id());
CREATE POLICY facility_member_select ON facilities FOR SELECT TO caregrid_app
  USING (organization_id IN (SELECT app_user_org_ids()));
CREATE POLICY department_rw ON departments FOR ALL TO caregrid_app
  USING (app_is_platform() OR organization_id = app_org_id())
  WITH CHECK (app_is_platform() OR organization_id = app_org_id());

-- Users are global identities. Visible to themselves, to the auth service, to Super Admin, and to
-- members of an organization where the user holds a role.
CREATE POLICY user_select ON users FOR SELECT TO caregrid_app
  USING (
    id = app_user_id() OR app_is_authn() OR app_is_platform()
    OR EXISTS (SELECT 1 FROM role_assignments ra
               WHERE ra.user_id = users.id AND ra.organization_id = app_org_id())
  );
CREATE POLICY user_insert ON users FOR INSERT TO caregrid_app
  WITH CHECK (app_is_platform() OR app_org_id() IS NOT NULL);
CREATE POLICY user_update ON users FOR UPDATE TO caregrid_app
  USING (id = app_user_id() OR app_is_authn() OR app_is_platform()
         OR EXISTS (SELECT 1 FROM role_assignments ra
                    WHERE ra.user_id = users.id AND ra.organization_id = app_org_id()));

CREATE POLICY role_assignment_select ON role_assignments FOR SELECT TO caregrid_app
  USING (user_id = app_user_id() OR organization_id = app_org_id() OR app_is_platform() OR app_is_authn());
CREATE POLICY role_assignment_write ON role_assignments FOR INSERT TO caregrid_app
  WITH CHECK (organization_id = app_org_id() OR app_is_platform());
CREATE POLICY role_assignment_update ON role_assignments FOR UPDATE TO caregrid_app
  USING (organization_id = app_org_id() OR app_is_platform());

-- Credentials and sessions: only the owning user, or the authentication service.
CREATE POLICY mfa_factor_owner ON mfa_factors FOR ALL TO caregrid_app
  USING (user_id = app_user_id() OR app_is_authn()) WITH CHECK (user_id = app_user_id() OR app_is_authn());
CREATE POLICY recovery_code_owner ON mfa_recovery_codes FOR ALL TO caregrid_app
  USING (user_id = app_user_id() OR app_is_authn()) WITH CHECK (user_id = app_user_id() OR app_is_authn());
CREATE POLICY login_challenge_authn ON login_challenges FOR ALL TO caregrid_app
  USING (app_is_authn()) WITH CHECK (app_is_authn());
CREATE POLICY session_owner ON sessions FOR ALL TO caregrid_app
  USING (user_id = app_user_id() OR app_is_authn()) WITH CHECK (user_id = app_user_id() OR app_is_authn());

-- PHI tables: strictly the active organization. Platform scope does NOT grant access: Super Admin
-- must enter an organization context through break-the-glass to see any PHI.
CREATE POLICY patient_tenant ON patients FOR ALL TO caregrid_app
  USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
CREATE POLICY care_relationship_tenant ON care_relationships FOR ALL TO caregrid_app
  USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
CREATE POLICY break_glass_tenant ON break_glass_events FOR ALL TO caregrid_app
  USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
CREATE POLICY compliance_alert_tenant ON compliance_alerts FOR ALL TO caregrid_app
  USING (organization_id = app_org_id() OR (organization_id IS NULL AND app_is_platform()))
  WITH CHECK (organization_id = app_org_id() OR organization_id IS NULL);

-- Audit: anyone may append events for their own context (or platform-level events with no org);
-- reading is limited to the active organization (the API additionally requires audit:read).
CREATE POLICY audit_insert ON audit_events FOR INSERT TO caregrid_app
  WITH CHECK (organization_id IS NULL OR organization_id = app_org_id());
CREATE POLICY audit_select ON audit_events FOR SELECT TO caregrid_app
  USING (organization_id = app_org_id() OR (organization_id IS NULL AND app_is_platform()));

-- ───────────────────────── Append-only, hash-chained audit log ─────────────────────────

CREATE TABLE audit_chain_head (
  id        boolean PRIMARY KEY DEFAULT true CHECK (id),
  last_seq  bigint  NOT NULL,
  last_hash char(64) NOT NULL
);
INSERT INTO audit_chain_head (last_seq, last_hash) VALUES (0, repeat('0', 64));
REVOKE ALL ON audit_chain_head FROM PUBLIC;

-- Canonical payload of an audit row: every column except the hashes, timestamps rendered in UTC
-- so the result does not depend on the session time zone. jsonb::text is deterministic.
CREATE FUNCTION audit_payload(r audit_events) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT ((to_jsonb(r) - 'prev_hash' - 'hash' - 'occurred_at')
          || jsonb_build_object('occurred_at',
               to_char(r.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')))::text
$$;

CREATE FUNCTION audit_chain_hash(prev text, payload text) RETURNS char(64) LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(prev || '|' || payload, 'UTF8')), 'hex')::char(64)
$$;

-- Assigns seq and links the row into the chain. The head row lock serializes writers until
-- commit, so seq order is chain order even under concurrency.
CREATE FUNCTION audit_events_link() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public AS $$
DECLARE
  head audit_chain_head%ROWTYPE;
BEGIN
  SELECT * INTO head FROM audit_chain_head WHERE id FOR UPDATE;
  NEW.seq := head.last_seq + 1;
  NEW.occurred_at := clock_timestamp();   -- server time only; clients cannot backdate events
  NEW.prev_hash := head.last_hash;
  NEW.hash := audit_chain_hash(NEW.prev_hash, audit_payload(NEW));
  UPDATE audit_chain_head SET last_seq = NEW.seq, last_hash = NEW.hash WHERE id;
  RETURN NEW;
END $$;

CREATE TRIGGER audit_events_link BEFORE INSERT ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_link();

CREATE FUNCTION reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is not permitted (append-only / no hard delete)', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER audit_events_immutable BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();

-- Recomputes the whole chain. Returns the first broken seq (NULL when intact) and the number of
-- rows checked. Runs as owner so it sees every tenant's rows; exposed to the app for compliance.
CREATE FUNCTION audit_verify_chain()
RETURNS TABLE (first_broken_seq bigint, rows_checked bigint, head_seq bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r audit_events%ROWTYPE;
  prev text := repeat('0', 64);
  expected_seq bigint := 1;
  n bigint := 0;
BEGIN
  first_broken_seq := NULL;
  FOR r IN SELECT * FROM audit_events ORDER BY seq LOOP
    n := n + 1;
    IF r.seq <> expected_seq OR r.prev_hash <> prev
       OR r.hash <> audit_chain_hash(prev, audit_payload(r)) THEN
      first_broken_seq := r.seq;
      EXIT;
    END IF;
    prev := r.hash;
    expected_seq := expected_seq + 1;
  END LOOP;
  rows_checked := n;
  SELECT last_seq INTO head_seq FROM audit_chain_head;
  -- Rows deleted from the end of the chain are detected by comparing against the head.
  IF first_broken_seq IS NULL AND head_seq <> expected_seq - 1 THEN
    first_broken_seq := expected_seq;
  END IF;
  RETURN NEXT;
END $$;
REVOKE ALL ON FUNCTION audit_verify_chain() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit_verify_chain() TO caregrid_app;

-- ───────────────────────── Clinical data: no hard delete + history ─────────────────────────

CREATE TABLE patients_history (
  history_id      bigserial PRIMARY KEY,
  patient_id      uuid        NOT NULL,
  organization_id uuid        NOT NULL,
  operation       text        NOT NULL,
  changed_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_by      uuid,
  row_data        jsonb       NOT NULL
);
CREATE INDEX patients_history_patient_idx ON patients_history (organization_id, patient_id, changed_at);
ALTER TABLE patients_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY patients_history_tenant ON patients_history FOR SELECT TO caregrid_app
  USING (organization_id = app_org_id());
GRANT SELECT ON patients_history TO caregrid_app;

-- Generic history writer: <table>_history must have (<entity>_id, organization_id, operation,
-- changed_by, row_data). Later phases attach it to every clinical table.
CREATE FUNCTION capture_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public AS $$
BEGIN
  EXECUTE format(
    'INSERT INTO %I (%I, organization_id, operation, changed_by, row_data) VALUES ($1, $2, $3, $4, $5)',
    TG_TABLE_NAME || '_history', TG_ARGV[0])
  USING NEW.id, NEW.organization_id, TG_OP, app_user_id(), to_jsonb(NEW);
  RETURN NEW;
END $$;

CREATE TRIGGER patients_history AFTER INSERT OR UPDATE ON patients
  FOR EACH ROW EXECUTE FUNCTION capture_history('patient_id');
CREATE TRIGGER patients_no_delete BEFORE DELETE ON patients
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER care_relationships_no_delete BEFORE DELETE ON care_relationships
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER break_glass_no_delete BEFORE DELETE ON break_glass_events
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
