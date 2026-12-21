import { Module, type DynamicModule, type MiddlewareConsumer, type NestModule } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { AccessModule } from "./access/access.module.js";
import { PermissionGuard } from "./access/permission.guard.js";
import { OrganizationsController } from "./admin/organizations.controller.js";
import { AuditInterceptor } from "./audit/audit.interceptor.js";
import { AuditModule } from "./audit/audit.module.js";
import { AuthGuard } from "./auth/auth.guard.js";
import { AuthModule } from "./auth/auth.module.js";
import { AuditExceptionFilter } from "./common/exception.filter.js";
import { RequestContextMiddleware } from "./common/request-context.middleware.js";
import { ComplianceModule } from "./compliance/compliance.module.js";
import { APP_CONFIG, type AppConfig } from "./config/config.js";
import { CryptoModule } from "./crypto/crypto.module.js";
import { DatabaseModule } from "./database/database.module.js";
import { HealthController } from "./health/health.controller.js";
import { PatientsModule } from "./patients/patients.module.js";
import { TenantGuard } from "./tenancy/tenant.guard.js";
import { ClinicalModule } from "./clinical/clinical.module.js";
import { FeatureFlagGuard } from "./features/feature-flag.guard.js";
import { FeaturesModule } from "./features/features.module.js";

@Module({})
class ConfigModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: ConfigModule,
      global: true,
      providers: [{ provide: APP_CONFIG, useValue: config }],
      exports: [APP_CONFIG],
    };
  }
}

/**
 * The shared request pipeline (spec §17: auth → tenant scope → feature flag → audit, never per route):
 *   RequestContextMiddleware  request id, PHI-in-URL rejection
 *   AuthGuard                 who is calling (session, MFA)
 *   TenantGuard               which organization/facility, which roles
 *   FeatureFlagGuard          feature on for this user/role/facility/org (API enforces, not only UI)
 *   PermissionGuard           RBAC; ABAC is applied per patient by PatientAccessService
 *   AuditInterceptor          success audit, fail-closed
 *   AuditExceptionFilter      denial/failure audit, PHI-safe errors
 * Global guards run in registration order.
 */
@Module({})
export class AppModule implements NestModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(config),
        DatabaseModule,
        CryptoModule,
        AuditModule,
        ComplianceModule,
        AuthModule,
        AccessModule,
        PatientsModule,
        FeaturesModule,
        ClinicalModule,
      ],
      controllers: [HealthController, OrganizationsController],
      providers: [
        { provide: APP_GUARD, useExisting: AuthGuard },
        { provide: APP_GUARD, useClass: TenantGuard },
        { provide: APP_GUARD, useExisting: FeatureFlagGuard },
        { provide: APP_GUARD, useClass: PermissionGuard },
        { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
        { provide: APP_FILTER, useClass: AuditExceptionFilter },
      ],
    };
  }

  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestContextMiddleware).forRoutes("*path");
  }
}
