// Entry point of the `mcp` container: node src/mcp/main.ts
// Reads only PUBLIC_DB_PATH. Writes only to stdout (one JSON line per request, no personal data).

import { readEnv } from "./config.ts";
import { JobStore } from "./data.ts";
import { createMcpServer } from "./server.ts";

const env = readEnv();
const store = new JobStore(env.publicDbPath);
try {
  store.init();
} catch (e) {
  console.error(JSON.stringify({ level: "fatal", message: `cannot load the public copy: ${(e as Error).message}` }));
  process.exit(1);
}

const server = createMcpServer({
  store,
  bulkUrl: env.bulkUrl,
  allowedOrigins: env.allowedOrigins,
  trustProxy: env.trustProxy,
  log: (line) => process.stdout.write(JSON.stringify(line) + "\n"),
});
server.listen(env.port, "0.0.0.0", () => console.log(JSON.stringify({ level: "info", message: "listening", port: env.port })));

const stop = () => server.close(() => process.exit(0));
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
process.on("unhandledRejection", () => {
  console.error(JSON.stringify({ level: "fatal", message: "unhandled rejection" }));
  process.exit(1);
});
