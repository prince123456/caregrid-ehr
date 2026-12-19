import { Global, Module } from "@nestjs/common";
import { FieldCipher, LocalKeyManagementService } from "@caregrid/shared";
import { APP_CONFIG, type AppConfig } from "../config/config.js";

export const KMS = Symbol("KMS");

@Global()
@Module({
  providers: [
    {
      provide: KMS,
      inject: [APP_CONFIG],
      // Production binds the AWS KMS adapter here (Phase 11, with Terraform); same interface.
      useFactory: (c: AppConfig) => LocalKeyManagementService.fromEnv(c.LOCAL_KMS_MASTER_KEYS),
    },
    {
      provide: FieldCipher,
      inject: [KMS, APP_CONFIG],
      useFactory: (kms: LocalKeyManagementService, c: AppConfig) =>
        new FieldCipher(kms, Buffer.from(c.BLIND_INDEX_KEY, "base64")),
    },
  ],
  exports: [KMS, FieldCipher],
})
export class CryptoModule {}
