import { Global, Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module.js";
import { FeatureFlagGuard } from "./feature-flag.guard.js";
import { FeatureFlagService } from "./feature-flag.service.js";
import { FeaturesController } from "./features.controller.js";

@Global()
@Module({
  imports: [AuditModule],
  controllers: [FeaturesController],
  providers: [FeatureFlagService, FeatureFlagGuard],
  exports: [FeatureFlagService, FeatureFlagGuard],
})
export class FeaturesModule {}
