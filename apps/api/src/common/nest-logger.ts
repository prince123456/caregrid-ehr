import type { LoggerService } from "@nestjs/common";
import { createLogger, type Logger } from "@caregrid/shared";

/** Routes Nest's own framework logs through the PHI-redacting logger. */
export class RedactingNestLogger implements LoggerService {
  private readonly logger: Logger;

  constructor(level?: string) {
    this.logger = createLogger({ name: "api", level });
  }

  log(message: unknown, context?: string) {
    this.logger.info({ context }, String(message));
  }
  error(message: unknown, trace?: string, context?: string) {
    this.logger.error({ context, trace }, String(message));
  }
  warn(message: unknown, context?: string) {
    this.logger.warn({ context }, String(message));
  }
  debug(message: unknown, context?: string) {
    this.logger.debug({ context }, String(message));
  }
  verbose(message: unknown, context?: string) {
    this.logger.trace({ context }, String(message));
  }
}
