import { loadDotEnv } from "./bootstrap/env.js";
import { createFactoryApplication } from "./bootstrap/factory.js";
import { loadFactoryConfigFromProcess } from "./config/index.js";

loadDotEnv(process.env.FACTORY_ENV_FILE ?? ".env");

try {
  const app = await createFactoryApplication(
    await loadFactoryConfigFromProcess(),
  );
  try {
    const address = await app.start();
    process.stdout.write(`Factory Dust listening at ${address}\n`);
  } catch (error) {
    await app.close();
    throw error;
  }
  const shutdown = (): void => {
    void app.close().catch(() => {
      process.stderr.write("Factory shutdown failed\n");
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
} catch {
  process.stderr.write(
    "Factory startup failed; check provider/model environment, operator policy, and database path\n",
  );
  process.exitCode = 1;
}
