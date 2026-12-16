import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CORE_IPC_ERROR_CODES,
  CORE_IPC_MAX_MESSAGE_BYTES,
  CORE_PROTOCOL_VERSION,
  newUuidV7,
  problemDetailsSchema,
  type CoreIpcOutcome,
  type CoreIpcPingResult,
} from '@wewant-memory/shared';
import { pingCore } from '../src/shim/core-ipc-client';

type Responder = (requestLine: string) => string | undefined;

interface RawPipeServer {
  pipeName: string;
  close(): Promise<void>;
}

const openServers: RawPipeServer[] = [];

async function startRawPipeServer(responder: Responder): Promise<RawPipeServer> {
  const pipeName = `\\\\.\\pipe\\wewant-memory-client-test-${newUuidV7()}`;
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => {
      sockets.delete(socket);
    });
    socket.on('error', () => undefined);
    let buffer = '';
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const newlineIndex = buffer.indexOf('\n');
      if (newlineIndex === -1) {
        return;
      }
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      const response = responder(line);
      if (response !== undefined) {
        socket.write(response);
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(pipeName);
  });

  const handle: RawPipeServer = {
    pipeName,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error !== undefined) {
            reject(error);
            return;
          }
          resolve();
        });
        for (const socket of sockets) {
          socket.destroy();
        }
      }),
  };
  openServers.push(handle);
  return handle;
}

function pingOptions(pipeName: string, timeoutMs = 1_000) {
  return {
    pipeName,
    token: 'install-token',
    protocolVersion: CORE_PROTOCOL_VERSION,
    timeoutMs,
  };
}

function expectProblem(outcome: CoreIpcOutcome<CoreIpcPingResult>, code: string, status: number) {
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) {
    expect(problemDetailsSchema.parse(outcome.error)).toMatchObject({ code, status });
  }
}

afterEach(async () => {
  for (const server of openServers.splice(0)) {
    try {
      await server.close();
    } catch {
      // 测试失败后的兜底清理
    }
  }
});

describe('core IPC 客户端', () => {
  it('发送带令牌与协议版本的 ping 并解析 core 状态', async () => {
    const result: CoreIpcPingResult = {
      pid: 4_242,
      protocolVersion: CORE_PROTOCOL_VERSION,
      schemaVersion: '001_initial',
    };
    let received: unknown;
    const server = await startRawPipeServer((line) => {
      received = JSON.parse(line);
      return `${JSON.stringify({ ok: true, result })}\n`;
    });

    const outcome = await pingCore(pingOptions(server.pipeName));

    expect(received).toEqual({
      protocolVersion: CORE_PROTOCOL_VERSION,
      method: 'ping',
      token: 'install-token',
    });
    expect(outcome).toEqual({ ok: true, result });
  });

  it('核心连接不存在时返回 core.not_running', async () => {
    const pipeName = `\\\\.\\pipe\\wewant-memory-client-test-missing-${newUuidV7()}`;
    const outcome = await pingCore(pingOptions(pipeName, 100));
    expectProblem(outcome, CORE_IPC_ERROR_CODES.coreNotRunning, 503);
  });

  it('有界时间内无响应返回 core.timeout', async () => {
    const server = await startRawPipeServer(() => undefined);
    const startedAt = Date.now();
    const outcome = await pingCore(pingOptions(server.pipeName, 50));
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expectProblem(outcome, CORE_IPC_ERROR_CODES.coreTimeout, 504);
    if (!outcome.ok) {
      expect(outcome.error.context).toMatchObject({ timeoutMs: 50 });
    }
  });

  it.each([
    ['空响应', '\n'],
    ['非 JSON 响应', 'not-json\n'],
    ['不符合响应 schema 的 JSON', '{"ok":true}\n'],
    ['结果不符合 ping schema', '{"ok":true,"result":{"pid":0}}\n'],
    ['超出大小上限的响应', `${'x'.repeat(CORE_IPC_MAX_MESSAGE_BYTES + 1)}\n`],
  ])('%s 返回 ipc.invalid_response', async (_label, response) => {
    const server = await startRawPipeServer(() => response);
    const outcome = await pingCore(pingOptions(server.pipeName));
    expectProblem(outcome, CORE_IPC_ERROR_CODES.invalidResponse, 502);
  });
});
