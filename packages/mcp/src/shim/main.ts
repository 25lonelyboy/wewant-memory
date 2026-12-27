#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { resolveRuntimeDir } from '@wewant-memory/ipc';
import { createShimServer } from './server';

async function main(): Promise<void> {
  const server = createShimServer({ runtimeDir: resolveRuntimeDir(process.env) });
  await server.connect(new StdioServerTransport());
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`wewant-memory MCP shim failed: ${message}\n`);
  process.exitCode = 1;
});
