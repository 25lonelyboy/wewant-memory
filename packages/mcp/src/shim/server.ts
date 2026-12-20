import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  APP_VERSION,
  serializeProblemDetails,
  type CoreIpcOutcome,
  type CoreIpcPingResult,
  type ProblemDetails,
} from '@wewant-memory/shared';
import { pingRunningCore } from './core-discovery';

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

function pingToolResult(outcome: CoreIpcOutcome<CoreIpcPingResult>) {
  if (!outcome.ok) {
    return errorToolResult(outcome.error);
  }
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(outcome.result) }],
  };
}

export function createShimServer(options: ShimServerOptions): McpServer {
  const server = new McpServer({ name: 'wewant-memory', version: APP_VERSION });
  server.registerTool(
    PING_TOOL_NAME,
    {
      title: 'Ping core',
      description: 'Check connectivity to the running wewant-memory core and return its status.',
    },
    async () =>
      pingToolResult(
        await pingRunningCore({
          runtimeDir: options.runtimeDir,
          ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        }),
      ),
  );
  return server;
}
