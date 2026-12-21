-- Release 1 security: RLS, grants, history and immutability for scheduling, encounters, notes,
-- telehealth, feature flags and eCR. Same contract as 20261219000100_security.

GRANT SELECT, INSERT, UPDATE ON
  appointments, encounters, notes, note_addenda, conditions, observations,
  telehealth_sessions, chat_messages, transcript_segments, ecr_reports,
  feature_flags, feature_flag_overrides
TO caregrid_app;

ALTER TABLE appointments          ENABLE ROW LEVEL SECURITY;
ALTER TABLE encounters            ENABLE ROW LEVEL SECURITY;
ALTER TABLE notes                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE note_addenda          ENABLE ROW LEVEL SECURITY;
ALTER TABLE conditions            ENABLE ROW LEVEL SECURITY;
ALTER TABLE observations          ENABLE ROW LEVEL SECURITY;
ALTER TABLE telehealth_sessions   ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_messages         ENABLE ROW LEVEL SECURITY;
ALTER TABLE transcript_segments   ENABLE ROW LEVEL SECURITY;
ALTER TABLE ecr_reports           ENABLE ROW LEVEL SECURITY;
ALTER TABLE feature_flags         ENABLE ROW LEVEL SECURITY;
ALTER TABLE feature_flag_overrides ENABLE ROW LEVEL SECURITY;

-- PHI tables: active organization only (platform scope never unlocks PHI).
CREATE POLICY appointments_tenant ON appointments FOR ALL TO caregrid_app
  USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
CREATE POLICY encounters_tenant ON encounters FOR ALL TO caregrid_app
  USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
CREATE POLICY notes_tenant ON notes FOR ALL TO caregrid_app
  USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
CREATE POLICY note_addenda_tenant ON note_addenda FOR ALL TO caregrid_app
  USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
CREATE POLICY conditions_tenant ON conditions FOR ALL TO caregrid_app
  USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
CREATE POLICY observations_tenant ON observations FOR ALL TO caregrid_app
  USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
CREATE POLICY telehealth_tenant ON telehealth_sessions FOR ALL TO caregrid_app
  USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
CREATE POLICY chat_tenant ON chat_messages FOR ALL TO caregrid_app
  USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
CREATE POLICY transcript_tenant ON transcript_segments FOR ALL TO caregrid_app
  USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
CREATE POLICY ecr_tenant ON ecr_reports FOR ALL TO caregrid_app
  USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());

-- Patient join links: the telehealth service resolves an opaque token before any tenant is known.
-- A SECURITY DEFINER lookup returns only routing ids for an unexpired token hash.
CREATE FUNCTION telehealth_resolve_join_token(p_hash text)
RETURNS TABLE (session_id uuid, organization_id uuid, encounter_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id, organization_id, encounter_id FROM telehealth_sessions
  WHERE join_token_hash = p_hash AND join_token_expires_at > now() AND status <> 'ENDED'
$$;
REVOKE ALL ON FUNCTION telehealth_resolve_join_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION telehealth_resolve_join_token(text) TO caregrid_app;

-- Feature flags: definitions are readable by everyone authenticated, writable at platform scope.
CREATE POLICY flags_read ON feature_flags FOR SELECT TO caregrid_app USING (true);
CREATE POLICY flags_write ON feature_flags FOR INSERT TO caregrid_app WITH CHECK (app_is_platform());
CREATE POLICY flags_update ON feature_flags FOR UPDATE TO caregrid_app USING (app_is_platform());
-- Overrides: platform/role-wide ones (organization_id NULL) are readable by all, written by Super Admin;
-- organization-scoped ones belong to that organization.
CREATE POLICY overrides_read ON feature_flag_overrides FOR SELECT TO caregrid_app
  USING (organization_id IS NULL OR organization_id = app_org_id() OR app_is_platform());
CREATE POLICY overrides_insert ON feature_flag_overrides FOR INSERT TO caregrid_app
  WITH CHECK (app_is_platform() OR (organization_id IS NOT NULL AND organization_id = app_org_id()));
CREATE POLICY overrides_update ON feature_flag_overrides FOR UPDATE TO caregrid_app
  USING (app_is_platform() OR (organization_id IS NOT NULL AND organization_id = app_org_id()));

-- No hard deletes on clinical data.
CREATE TRIGGER encounters_no_delete BEFORE DELETE ON encounters FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER notes_no_delete BEFORE DELETE ON notes FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER note_addenda_no_delete BEFORE DELETE ON note_addenda FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER conditions_no_delete BEFORE DELETE ON conditions FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER observations_no_delete BEFORE DELETE ON observations FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER chat_no_delete BEFORE DELETE ON chat_messages FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER ecr_no_delete BEFORE DELETE ON ecr_reports FOR EACH ROW EXECUTE FUNCTION reject_mutation();

-- Signed notes are immutable; corrections go in note_addenda (spec §5.4). Enforced in the database.
CREATE FUNCTION notes_signed_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'SIGNED' THEN
    RAISE EXCEPTION 'Signed notes cannot be changed; add an addendum' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER notes_signed_immutable BEFORE UPDATE ON notes FOR EACH ROW EXECUTE FUNCTION notes_signed_immutable();
-- Addenda are append-only.
CREATE TRIGGER note_addenda_immutable BEFORE UPDATE ON note_addenda FOR EACH ROW EXECUTE FUNCTION reject_mutation();

-- History for notes (the full text of every draft save and the signing).
CREATE TABLE notes_history (
  history_id      bigserial PRIMARY KEY,
  note_id         uuid        NOT NULL,
  organization_id uuid        NOT NULL,
  operation       text        NOT NULL,
  changed_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_by      uuid,
  row_data        jsonb       NOT NULL
);
ALTER TABLE notes_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY notes_history_tenant ON notes_history FOR SELECT TO caregrid_app USING (organization_id = app_org_id());
GRANT SELECT ON notes_history TO caregrid_app;
CREATE TRIGGER notes_history AFTER INSERT OR UPDATE ON notes FOR EACH ROW EXECUTE FUNCTION capture_history('note_id');

CREATE TABLE encounters_history (
  history_id      bigserial PRIMARY KEY,
  encounter_id    uuid        NOT NULL,
  organization_id uuid        NOT NULL,
  operation       text        NOT NULL,
  changed_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_by      uuid,
  row_data        jsonb       NOT NULL
);
ALTER TABLE encounters_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY encounters_history_tenant ON encounters_history FOR SELECT TO caregrid_app USING (organization_id = app_org_id());
GRANT SELECT ON encounters_history TO caregrid_app;
CREATE TRIGGER encounters_history AFTER INSERT OR UPDATE ON encounters FOR EACH ROW EXECUTE FUNCTION capture_history('encounter_id');

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO caregrid_app;

-- Platform feature flag catalogue (spec §4).
INSERT INTO feature_flags (key, description, parent_key, default_on, updated_at) VALUES
  ('telehealth', 'Telehealth module', NULL, true, now()),
  ('telehealth.video', 'Video visits', 'telehealth', true, now()),
  ('telehealth.audio_only', 'Audio-only visits', 'telehealth', true, now()),
  ('telehealth.chat', 'In-visit chat', 'telehealth', true, now()),
  ('ai.ambient_scribe', 'AI draft SOAP note from visit transcript', NULL, true, now()),
  ('ai.consent_autofill', 'AI consent form auto-fill', 'telehealth', false, now()),
  ('interop.fhir_api', 'FHIR R4 API', NULL, true, now()),
  ('interop.ecr', 'Electronic case reporting', NULL, true, now()),
  ('module.scheduling', 'Scheduling', NULL, true, now());
