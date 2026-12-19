import { pino, type Logger, type LoggerOptions, type DestinationStream } from "pino";
import { redact, redactString } from "./redaction.js";

export type { Logger } from "pino";

export interface LoggerConfig {
  name: string;
  level?: string;
  /** Extra static fields (service, version, environment). Never put PHI here. */
  base?: Record<string, unknown>;
  destination?: DestinationStream;
}

/**
 * Structured JSON logger with PHI redaction applied to every log record: the merged object and
 * the message string. All services must log through this; `console.*` is banned by lint.
 */
export function createLogger(config: LoggerConfig): Logger {
  const options: LoggerOptions = {
    name: config.name,
    level: config.level ?? process.env.LOG_LEVEL ?? "info",
    base: { service: config.name, ...config.base },
    timestamp: pino.stdTimeFunctions.epochTime,
    messageKey: "msg",
    formatters: {
      level: (label) => ({ level: label }),
      log: (obj) => redact(obj),
    },
    hooks: {
      logMethod(args, method) {
        const safe = args.map((a) => (typeof a === "string" ? redactString(a) : a)) as Parameters<
          typeof method
        >;
        method.apply(this, safe);
      },
    },
    serializers: {
      err: (e: unknown) => redact(e),
      error: (e: unknown) => redact(e),
    },
  };
  return config.destination ? pino(options, config.destination) : pino(options);
}
