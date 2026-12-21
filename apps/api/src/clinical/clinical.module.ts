import { Module } from "@nestjs/common";
import { AccessModule } from "../access/access.module.js";
import { AuditModule } from "../audit/audit.module.js";
import { AuthModule } from "../auth/auth.module.js";
import { ScribeService } from "../ai/scribe.service.js";
import { PlatformController, UsersController } from "../admin/users.controller.js";
import { DemoController } from "../demo/demo.controller.js";
import { EcrController } from "../ecr/ecr.controller.js";
import { EcrService } from "../ecr/ecr.service.js";
import { FhirController } from "../fhir/fhir.controller.js";
import { PatientDirectoryController } from "../patients/directory.controller.js";
import { SchedulingController } from "../scheduling/scheduling.controller.js";
import { RealtimeServer } from "../telehealth/realtime.server.js";
import { TelehealthService } from "../telehealth/telehealth.service.js";
import { VisitController } from "../telehealth/visit.controller.js";
import { EncountersController } from "./encounters.controller.js";

/** Release 1 clinical surface: scheduling, visits and notes, telehealth, FHIR, eCR, admin. */
@Module({
  imports: [AccessModule, AuditModule, AuthModule],
  controllers: [
    PatientDirectoryController,
    SchedulingController,
    EncountersController,
    VisitController,
    FhirController,
    EcrController,
    UsersController,
    PlatformController,
    DemoController,
  ],
  providers: [ScribeService, EcrService, TelehealthService, RealtimeServer],
  exports: [RealtimeServer, TelehealthService],
})
export class ClinicalModule {}
