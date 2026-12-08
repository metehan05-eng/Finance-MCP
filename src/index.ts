#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createFinansServer } from "./server.js";

async function main() {
  const server = createFinansServer();

  const transport = new StdioServerTransport();
  await server.connect(transport);

  console.error("finans-mcp v1.7.0 — stdio üzerinde çalışıyor. (58 tool, 4 prompt aktif)");
}

main().catch((error) => {
  console.error("finans-mcp başlatılamadı:", error);
  process.exit(1);
});
