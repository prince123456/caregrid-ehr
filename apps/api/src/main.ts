import "dotenv/config";
import { createLogger } from "@caregrid/shared";
import { attachRealtime, createApp } from "./bootstrap.js";
import { loadConfig } from "./config/config.js";

const log = createLogger({ name: "api" });

async function main() {
  const config = loadConfig();
  const app = await createApp(config);
  await app.init();
  attachRealtime(app);
  await app.listen(config.PORT);
  log.info({ port: config.PORT, authMode: config.AUTH_MODE }, "CareGrid API listening");
}

main().catch((err: unknown) => {
  log.fatal({ err }, "API failed to start");
  process.exit(1);
});
