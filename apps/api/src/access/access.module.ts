import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module.js";
import { ComplianceModule } from "../compliance/compliance.module.js";
import { PatientAccessService } from "./patient-access.service.js";

@Module({
  imports: [AuditModule, ComplianceModule],
  providers: [PatientAccessService],
  exports: [PatientAccessService],
})
export class AccessModule {}
