-- CreateTable
CREATE TABLE "provider_licenses" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "state" CHAR(2) NOT NULL,
    "number" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'STATE',
    "expires_at" DATE NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "provider_licenses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "provider_licenses_user_id_state_idx" ON "provider_licenses"("user_id", "state");


GRANT SELECT, INSERT, UPDATE ON provider_licenses TO caregrid_app;
ALTER TABLE provider_licenses ENABLE ROW LEVEL SECURITY;
-- Licensure is public-record information about the clinician, not PHI: readable by any authenticated
-- context (the telehealth check runs with the visit's tenant); writable by admins.
CREATE POLICY licenses_read ON provider_licenses FOR SELECT TO caregrid_app USING (true);
CREATE POLICY licenses_write ON provider_licenses FOR INSERT TO caregrid_app WITH CHECK (app_is_platform() OR app_org_id() IS NOT NULL);
CREATE POLICY licenses_update ON provider_licenses FOR UPDATE TO caregrid_app USING (app_is_platform() OR app_org_id() IS NOT NULL);
