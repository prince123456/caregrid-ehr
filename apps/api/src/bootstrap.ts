import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { existsSync } from "node:fs";
import { join } from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { RealtimeServer } from "./telehealth/realtime.server.js";
import { AppModule } from "./app.module.js";
import type { AppConfig } from "./config/config.js";
import { RedactingNestLogger } from "./common/nest-logger.js";

export async function createApp(config: AppConfig): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config), {
    logger: new RedactingNestLogger(config.LOG_LEVEL),
    bodyParser: true,
  });
  app.disable("x-powered-by");
  if (config.TRUST_PROXY) app.set("trust proxy", 1);
  app.useBodyParser("json", { limit: "1mb" });
  const hsts = { maxAge: 63072000, includeSubDomains: true, preload: true };
  const apiHelmet = helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    hsts,
    referrerPolicy: { policy: "no-referrer" },
  });
  // The web app: same origin only. Next.js static export inlines its bootstrap scripts.
  const webHelmet = helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "blob:"],
        mediaSrc: ["'self'", "blob:"],
        // Helmet's default font-src allows any https: origin; fonts are bundled, so same origin only.
        fontSrc: ["'self'", "data:"],
        // 'self' also covers same-origin ws:/wss: (CSP Level 3), so no scheme wildcards.
        connectSrc: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
      },
    },
    hsts,
    referrerPolicy: { policy: "no-referrer" },
    // Every subresource is same-origin, so cross-origin isolation costs nothing here.
    crossOriginEmbedderPolicy: { policy: "require-corp" },
  });
  const isApi = (path: string) =>
    path.startsWith("/api/") || path.startsWith("/health/") || path.startsWith("/rt");
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (isApi(req.path)) return apiHelmet(req, res, next);
    res.setHeader("Permissions-Policy", "camera=(self), microphone=(self), geolocation=(), payment=()");
    return webHelmet(req, res, next);
  });
  if (config.WEB_DIST_DIR && existsSync(config.WEB_DIST_DIR)) {
    const dir = config.WEB_DIST_DIR;
    app.use(
      express.static(dir, {
        index: "index.html",
        extensions: ["html"],
        maxAge: "1h",
        setHeaders: (res, p) => {
          if (p.endsWith(".html")) res.setHeader("Cache-Control", "no-cache");
        },
      }),
    );
    // Unknown non-API paths fall back to the app shell's 404 page.
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== "GET" || isApi(req.path)) return next();
      const notFound = join(dir, "404.html");
      if (existsSync(notFound)) return res.status(404).sendFile(notFound);
      return next();
    });
  }
  app.setGlobalPrefix("api/v1", { exclude: ["health/live", "health/ready"] });
  app.enableShutdownHooks();
  return app;
}

/** Starts the telehealth realtime channel (Socket.IO at /rt) on the app's HTTP server. */
export function attachRealtime(app: INestApplication) {
  app.get(RealtimeServer).attach(app.getHttpServer());
}
