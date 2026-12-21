-- Clinical workflow: full registration, allergies, medications, structured visit notes, rooming.


-- AlterTable
ALTER TABLE "encounters" ADD COLUMN     "roomed_at" TIMESTAMPTZ(3),
ADD COLUMN     "roomed_by_id" UUID,
ADD COLUMN     "visit_type" VARCHAR(20) NOT NULL DEFAULT 'FOLLOW_UP';

-- AlterTable
ALTER TABLE "notes" ADD COLUMN     "sections" JSONB,
ADD COLUMN     "template" VARCHAR(40);

-- AlterTable
ALTER TABLE "patients" ADD COLUMN     "address_line1" TEXT,
ADD COLUMN     "address_line2" TEXT,
ADD COLUMN     "city" TEXT,
ADD COLUMN     "email" TEXT,
ADD COLUMN     "emergency_name" TEXT,
ADD COLUMN     "emergency_phone" TEXT,
ADD COLUMN     "emergency_relation" TEXT,
ADD COLUMN     "ethnicity" TEXT,
ADD COLUMN     "gender_identity" TEXT,
ADD COLUMN     "insurance_group" TEXT,
ADD COLUMN     "insurance_member_id" TEXT,
ADD COLUMN     "insurance_payer" TEXT,
ADD COLUMN     "insurance_subscriber" TEXT,
ADD COLUMN     "marital_status" TEXT,
ADD COLUMN     "middle_name" TEXT,
ADD COLUMN     "pharmacy" TEXT,
ADD COLUMN     "phone" TEXT,
ADD COLUMN     "postal_code" VARCHAR(10),
ADD COLUMN     "preferred_name" TEXT,
ADD COLUMN     "race" TEXT,
ADD COLUMN     "registered_by_id" UUID;

-- CreateTable
CREATE TABLE "patient_allergies" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "substance" TEXT NOT NULL,
    "reaction" TEXT,
    "severity" VARCHAR(16) NOT NULL DEFAULT 'moderate',
    "status" VARCHAR(16) NOT NULL DEFAULT 'active',
    "recorded_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "patient_allergies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patient_medications" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "dose" TEXT,
    "route" TEXT,
    "frequency" TEXT,
    "status" VARCHAR(16) NOT NULL DEFAULT 'active',
    "started_on" DATE,
    "prescribed_by_id" UUID,
    "encounter_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "patient_medications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "patient_allergies_organization_id_patient_id_idx" ON "patient_allergies"("organization_id", "patient_id");

-- CreateIndex
CREATE INDEX "patient_medications_organization_id_patient_id_idx" ON "patient_medications"("organization_id", "patient_id");

-- AddForeignKey
ALTER TABLE "patient_allergies" ADD CONSTRAINT "patient_allergies_organization_id_patient_id_fkey" FOREIGN KEY ("organization_id", "patient_id") REFERENCES "patients"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_medications" ADD CONSTRAINT "patient_medications_organization_id_patient_id_fkey" FOREIGN KEY ("organization_id", "patient_id") REFERENCES "patients"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Security: same contract as the release 1 PHI tables.
GRANT SELECT, INSERT, UPDATE ON patient_allergies, patient_medications TO caregrid_app;
ALTER TABLE patient_allergies   ENABLE ROW LEVEL SECURITY;
ALTER TABLE patient_medications ENABLE ROW LEVEL SECURITY;
CREATE POLICY patient_allergies_tenant ON patient_allergies FOR ALL TO caregrid_app
  USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
CREATE POLICY patient_medications_tenant ON patient_medications FOR ALL TO caregrid_app
  USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
-- No hard deletes: entries are marked inactive / entered-in-error instead.
CREATE TRIGGER patient_allergies_no_delete BEFORE DELETE ON patient_allergies FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER patient_medications_no_delete BEFORE DELETE ON patient_medications FOR EACH ROW EXECUTE FUNCTION reject_mutation();
