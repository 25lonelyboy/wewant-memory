import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createIpcClient, discoverRuntimeDescriptor } from '@wewant-memory/ipc';
import {
  APP_VERSION,
  pingOperation,
  serializeProblemDetails,
  type CoreOperationOutcome,
  type CorePingResult,
  type ProblemDetails,
} from '@wewant-memory/shared';

export const PING_TOOL_NAME = 'ping';

export interface ShimServerOptions {
  runtimeDir: string;
  timeoutMs?: number;
}

function errorToolResult(problem: ProblemDetails) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: serializeProblemDetails(problem) }],
  };
}

function pingToolResult(outcome: CoreOperationOutcome<CorePingResult>) {
  if (!outcome.ok) {
    return errorToolResult(outcome.error);
  }
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(outcome.result) }],
  };
}

async function pingRunningCore(
  options: ShimServerOptions,
): Promise<CoreOperationOutcome<CorePingResult>> {
  const discovered = await discoverRuntimeDescriptor(options.runtimeDir);
  if (!discovered.ok) {
    return discovered;
  }
  const client = createIpcClient({
    pipeName: discovered.result.pipeName,
    token: discovered.result.token,
  });
  return client.invoke(
    pingOperation,
    {},
    options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs },
  );
}

export function createShimServer(options: ShimServerOptions): McpServer {
  const server = new McpServer({ name: 'wewant-memory', version: APP_VERSION });
  server.registerTool(
    PING_TOOL_NAME,
    {
      title: 'Ping core',
      description: 'Check connectivity to the running wewant-memory core and return its status.',
    },
    async () => pingToolResult(await pingRunningCore(options)),
  );
  return server;
}
