import { Module } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { AuditModule } from "../audit/audit.module.js";
import { AuthController } from "./auth.controller.js";
import { AuthGuard } from "./auth.guard.js";
import { LocalAuthService } from "./local-auth.service.js";
import { discoveryKeyResolver, OIDC_KEY_RESOLVER, OidcService } from "./oidc.service.js";
import { SessionService } from "./session.service.js";

@Module({
  imports: [AuditModule],
  controllers: [AuthController],
  providers: [
    SessionService,
    LocalAuthService,
    OidcService,
    AuthGuard,
    {
      provide: OIDC_KEY_RESOLVER,
      inject: [APP_CONFIG],
      useFactory: (c: AppConfig) =>
        c.OIDC_ISSUER
          ? discoveryKeyResolver(c.OIDC_ISSUER, c.OIDC_JWKS_URI)
          : async () => {
              throw new Error("OIDC not configured");
            },
    },
  ],
  exports: [SessionService, AuthGuard],
})
export class AuthModule {}
