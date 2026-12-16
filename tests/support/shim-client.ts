import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { fileURLToPath } from 'node:url';
import { SHIM_RUNTIME_DIR_ENV } from '@wewant-memory/mcp';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const shimEntryPath = fileURLToPath(
  new URL('../../packages/mcp/src/shim/main.ts', import.meta.url),
);

function inheritedEnv(overrides: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      env[key] = value;
    }
  }
  return { ...env, ...overrides };
}

export interface ShimClient {
  client: Client;
  callPing(): Promise<CallToolResult>;
  close(): Promise<void>;
}

export async function startShimClient(runtimeDir: string): Promise<ShimClient> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', shimEntryPath],
    cwd: repoRoot,
    env: inheritedEnv({ [SHIM_RUNTIME_DIR_ENV]: runtimeDir }),
    stderr: 'pipe',
  });
  const client = new Client({ name: 'wewant-memory-shim-test', version: '0.0.0' });
  await client.connect(transport);
  return {
    client,
    callPing: async () =>
      CallToolResultSchema.parse(await client.callTool({ name: 'ping', arguments: {} })),
    close: () => client.close(),
  };
}
