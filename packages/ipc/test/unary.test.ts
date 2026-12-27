import { connect, createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  APP_VERSION,
  CORE_IPC_DEFAULT_RESPONSE_MAX_BYTES,
  CORE_IPC_REQUEST_MAX_BYTES,
  CORE_OPERATIONS,
  CORE_PROTOCOL_VERSION,
  createProblemDetails,
  defineCoreOperation,
  newUuidV7,
  pingOperation,
  problemDetailsSchema,
  uuidV7Schema,
  type CoreOperationOutcome,
} from '@wewant-memory/shared';
import {
  IPC_ERROR_CODES,
  createIpcClient,
  createOperationRegistration,
  ipcResponseSchema,
  startIpcServer,
  type BoundarySecurityPort,
  type IpcOperationContext,
  type IpcServer,
} from '../src/index';

type RawResponder = (requestLine: string, socket: Socket) => string | undefined;

interface RawPipeServer {
  pipeName: string;
  close(): Promise<void>;
}

const startedServers: IpcServer[] = [];
const rawServers: RawPipeServer[] = [];

function uniquePipeName(label: string): string {
  return `\\\\.\\pipe\\wewant-memory-ipc-test-${label}-${newUuidV7()}`;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const echoOperation = defineCoreOperation({
  name: 'test.echo',
  kind: 'read',
  capabilities: ['test.echo'],
  input: z.object({ text: z.string() }).strict(),
  output: z.object({ text: z.string() }).strict(),
});

const slowOperation = defineCoreOperation({
  name: 'test.slow',
  kind: 'read',
  capabilities: ['test.slow'],
  input: z.object({}).strict(),
  output: z.object({ done: z.boolean() }).strict(),
  timeoutMs: 50,
});

const largeOperation = defineCoreOperation({
  name: 'test.large',
  kind: 'read',
  capabilities: ['test.large'],
  input: z.object({}).strict(),
  output: z.object({ text: z.string() }).strict(),
  maxResponseBytes: 128 * 1024,
});

const TOKEN = 'install-token';

const noopSecurity: BoundarySecurityPort = {
  restrictFileToCurrentUser: () => Promise.resolve(),
  restrictNamedPipeToCurrentUser: () => Promise.resolve(),
};

function echoRegistration() {
  return createOperationRegistration(echoOperation, (params) => ({
    ok: true,
    result: { text: params.text },
  }));
}

async function startServer(
  options: Omit<Parameters<typeof startIpcServer>[0], 'pipeName' | 'security'>,
): Promise<IpcServer> {
  const server = await startIpcServer({
    pipeName: uniquePipeName('server'),
    ...options,
    security: noopSecurity,
  });
  startedServers.push(server);
  return server;
}

async function startEchoServer(): Promise<IpcServer> {
  return startServer({ token: TOKEN, operations: [echoRegistration()] });
}

async function startRawPipeServer(responder: RawResponder): Promise<RawPipeServer> {
  const pipeName = uniquePipeName('raw');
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
      const response = responder(line, socket);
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
  rawServers.push(handle);
  return handle;
}

function exchangeOnPipe(pipeName: string, data: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socket = connect(pipeName);
    let buffer = '';
    let settled = false;
    const settle = (value: unknown): void => {
      if (settled) {
        return;
      }
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.on('connect', () => {
      socket.write(data);
    });
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const newlineIndex = buffer.indexOf('\n');
      if (newlineIndex === -1) {
        return;
      }
      try {
        settle(JSON.parse(buffer.slice(0, newlineIndex)));
      } catch (error) {
        socket.destroy();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    socket.on('error', (error: Error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
  });
}

function sendRawRequest(pipeName: string, requestLine: string): Promise<unknown> {
  return exchangeOnPipe(pipeName, `${requestLine}\n`);
}

function expectProblem(outcome: CoreOperationOutcome<unknown>, code: string, status: number): void {
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) {
    expect(problemDetailsSchema.parse(outcome.error)).toMatchObject({ code, status });
  }
}

function expectErrorResponse(
  response: unknown,
  expected: { code: string; status: number; context?: Record<string, unknown> },
): void {
  const parsed = ipcResponseSchema.parse(response);
  expect(parsed.ok).toBe(false);
  if (!parsed.ok) {
    expect(parsed.error).toMatchObject(expected);
  }
}

afterEach(async () => {
  for (const server of startedServers.splice(0)) {
    try {
      await server.close();
    } catch {
      // 测试失败后的兜底清理
    }
  }
  for (const server of rawServers.splice(0)) {
    try {
      await server.close();
    } catch {
      // 测试失败后的兜底清理
    }
  }
});

describe('ipc 一元传输（真实命名管道 seam）', () => {
  it('通过真实命名管道调用 ping 契约，入参传给处理函数并校验请求上下文', async () => {
    const contexts: IpcOperationContext[] = [];
    const receivedParams: unknown[] = [];
    const pingResult = {
      pid: 4_242,
      protocolVersion: CORE_PROTOCOL_VERSION,
      appVersion: APP_VERSION,
      schemaVersion: '001_initial',
      operations: [...CORE_OPERATIONS.keys()],
    };
    const server = await startServer({
      token: TOKEN,
      operations: [
        createOperationRegistration(pingOperation, (params, context) => {
          receivedParams.push(params);
          contexts.push(context);
          return { ok: true, result: pingResult };
        }),
      ],
    });
    const client = createIpcClient({ pipeName: server.pipeName, token: TOKEN });

    const outcome = await client.invoke(pingOperation, {}, { requestId: 'req-ping-1' });

    expect(outcome).toEqual({ ok: true, result: pingResult });
    expect(receivedParams).toEqual([{}]);
    expect(contexts).toEqual([{ requestId: 'req-ping-1', method: 'ping' }]);
  });

  it('客户端请求携带 protocolVersion、token、method、requestId 与 params', async () => {
    const requests: unknown[] = [];
    const raw = await startRawPipeServer((line) => {
      requests.push(JSON.parse(line));
      return `${JSON.stringify({ ok: true, result: { text: 'hello' } })}\n`;
    });
    const client = createIpcClient({ pipeName: raw.pipeName, token: TOKEN });

    const outcome = await client.invoke(echoOperation, { text: 'hello' }, { requestId: 'req-1' });

    expect(outcome).toEqual({ ok: true, result: { text: 'hello' } });
    expect(requests).toEqual([
      {
        protocolVersion: CORE_PROTOCOL_VERSION,
        token: TOKEN,
        method: 'test.echo',
        requestId: 'req-1',
        params: { text: 'hello' },
      },
    ]);
  });

  it('未指定 requestId 时生成 UUIDv7', async () => {
    const requestIds: unknown[] = [];
    const raw = await startRawPipeServer((line) => {
      const parsed = JSON.parse(line) as { requestId?: unknown };
      requestIds.push(parsed.requestId);
      return `${JSON.stringify({ ok: true, result: { text: 'ok' } })}\n`;
    });
    const client = createIpcClient({ pipeName: raw.pipeName, token: TOKEN });

    await expect(client.invoke(echoOperation, { text: 'ok' })).resolves.toEqual({
      ok: true,
      result: { text: 'ok' },
    });
    expect(requestIds).toHaveLength(1);
    expect(uuidV7Schema.safeParse(requestIds[0]).success).toBe(true);
  });

  it('业务失败以 ProblemDetails 返回，不当作未预期异常', async () => {
    const server = await startServer({
      token: TOKEN,
      operations: [
        createOperationRegistration(echoOperation, () => ({
          ok: false,
          error: createProblemDetails({
            status: 404,
            code: 'project.not_found',
            title: 'Project not found',
            context: { projectId: 'p1' },
          }),
        })),
      ],
    });
    const client = createIpcClient({ pipeName: server.pipeName, token: TOKEN });

    const outcome = await client.invoke(echoOperation, { text: 'hi' });

    expect(outcome).toEqual({
      ok: false,
      error: {
        type: 'about:blank',
        status: 404,
        code: 'project.not_found',
        title: 'Project not found',
        context: { projectId: 'p1' },
      },
    });
  });
});

describe('ipc 请求校验顺序与错误', () => {
  const validRequest = {
    protocolVersion: CORE_PROTOCOL_VERSION,
    token: TOKEN,
    method: 'test.echo',
    requestId: 'req-1',
    params: { text: 'hi' },
  };

  it('非法 JSON 与非对象请求返回 ipc.invalid_request', async () => {
    const server = await startEchoServer();

    expectErrorResponse(await sendRawRequest(server.pipeName, '{not-json'), {
      status: 400,
      code: IPC_ERROR_CODES.invalidRequest,
    });
    expectErrorResponse(await sendRawRequest(server.pipeName, '[]'), {
      status: 400,
      code: IPC_ERROR_CODES.invalidRequest,
    });
  });

  it('请求形状先于令牌校验：缺少 requestId 或 params 返回 ipc.invalid_request', async () => {
    const server = await startEchoServer();

    const missingRequestId = { ...validRequest, requestId: '', token: '' };
    expectErrorResponse(await sendRawRequest(server.pipeName, JSON.stringify(missingRequestId)), {
      status: 400,
      code: IPC_ERROR_CODES.invalidRequest,
    });

    const unknownField = { ...validRequest, extra: true };
    expectErrorResponse(await sendRawRequest(server.pipeName, JSON.stringify(unknownField)), {
      status: 400,
      code: IPC_ERROR_CODES.invalidRequest,
    });

    const missingParams: Record<string, unknown> = { ...validRequest };
    delete missingParams['params'];
    expectErrorResponse(await sendRawRequest(server.pipeName, JSON.stringify(missingParams)), {
      status: 400,
      code: IPC_ERROR_CODES.invalidRequest,
    });
  });

  it('令牌缺失与错误被拒绝，且先于协议版本校验', async () => {
    const server = await startEchoServer();

    const missingToken = { ...validRequest };
    delete (missingToken as Partial<typeof validRequest>).token;
    expectErrorResponse(await sendRawRequest(server.pipeName, JSON.stringify(missingToken)), {
      status: 401,
      code: IPC_ERROR_CODES.tokenMissing,
    });

    const wrongTokenWithWrongProtocol = {
      ...validRequest,
      token: 'wrong-token',
      protocolVersion: '999',
      method: 'reboot',
    };
    expectErrorResponse(
      await sendRawRequest(server.pipeName, JSON.stringify(wrongTokenWithWrongProtocol)),
      { status: 401, code: IPC_ERROR_CODES.tokenInvalid },
    );
  });

  it('协议版本不匹配先于方法校验，context 携带 expected 与 received', async () => {
    const server = await startEchoServer();

    const mismatch = { ...validRequest, protocolVersion: '999', method: 'reboot' };
    expectErrorResponse(await sendRawRequest(server.pipeName, JSON.stringify(mismatch)), {
      status: 400,
      code: IPC_ERROR_CODES.protocolVersionMismatch,
      context: { expected: CORE_PROTOCOL_VERSION, received: '999' },
    });

    const missingProtocol = { ...validRequest };
    delete (missingProtocol as Partial<typeof validRequest>).protocolVersion;
    expectErrorResponse(await sendRawRequest(server.pipeName, JSON.stringify(missingProtocol)), {
      status: 400,
      code: IPC_ERROR_CODES.protocolVersionMismatch,
      context: { expected: CORE_PROTOCOL_VERSION, received: null },
    });
  });

  it('未知方法先于入参校验返回 ipc.method_not_found', async () => {
    const server = await startEchoServer();

    const unknownMethod = { ...validRequest, method: 'test.missing', params: { text: 123 } };
    expectErrorResponse(await sendRawRequest(server.pipeName, JSON.stringify(unknownMethod)), {
      status: 404,
      code: IPC_ERROR_CODES.methodNotFound,
      context: { method: 'test.missing' },
    });

    const invalidMethod = { ...validRequest, method: '' };
    expectErrorResponse(await sendRawRequest(server.pipeName, JSON.stringify(invalidMethod)), {
      status: 400,
      code: IPC_ERROR_CODES.invalidRequest,
    });
  });

  it('已知方法的非法入参返回 ipc.invalid_request，之后仍可正常调用', async () => {
    const server = await startEchoServer();

    expectErrorResponse(
      await sendRawRequest(
        server.pipeName,
        JSON.stringify({ ...validRequest, params: { text: 123 } }),
      ),
      { status: 400, code: IPC_ERROR_CODES.invalidRequest },
    );
    expectErrorResponse(
      await sendRawRequest(
        server.pipeName,
        JSON.stringify({ ...validRequest, params: { text: 'hi', extra: true } }),
      ),
      { status: 400, code: IPC_ERROR_CODES.invalidRequest },
    );

    const client = createIpcClient({ pipeName: server.pipeName, token: TOKEN });
    await expect(client.invoke(echoOperation, { text: 'still-works' })).resolves.toEqual({
      ok: true,
      result: { text: 'still-works' },
    });
  });

  it('超过 64KB 的请求（整行或未换行缓冲）返回 ipc.invalid_request', async () => {
    const server = await startEchoServer();
    const oversizedText = 'x'.repeat(CORE_IPC_REQUEST_MAX_BYTES);

    expectErrorResponse(
      await sendRawRequest(
        server.pipeName,
        JSON.stringify({ ...validRequest, params: { text: oversizedText } }),
      ),
      { status: 413, code: IPC_ERROR_CODES.invalidRequest },
    );

    expectErrorResponse(
      await exchangeOnPipe(server.pipeName, 'x'.repeat(CORE_IPC_REQUEST_MAX_BYTES + 1)),
      { status: 413, code: IPC_ERROR_CODES.invalidRequest },
    );
  });
});

describe('ipc 超时与大小上限', () => {
  it('按操作声明超时返回 core.timeout', async () => {
    const server = await startServer({
      token: TOKEN,
      operations: [
        createOperationRegistration(slowOperation, () => new Promise<never>(() => undefined)),
      ],
    });
    const client = createIpcClient({ pipeName: server.pipeName, token: TOKEN });

    const startedAt = Date.now();
    const outcome = await client.invoke(slowOperation, {});

    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expectProblem(outcome, IPC_ERROR_CODES.coreTimeout, 504);
    if (!outcome.ok) {
      expect(outcome.error.context).toMatchObject({ timeoutMs: 50 });
    }
  });

  it('调用时可覆盖操作声明的超时', async () => {
    const server = await startServer({
      token: TOKEN,
      operations: [
        createOperationRegistration(slowOperation, async () => {
          await delay(100);
          return { ok: true, result: { done: true } };
        }),
      ],
    });
    const client = createIpcClient({ pipeName: server.pipeName, token: TOKEN });

    const outcome = await client.invoke(slowOperation, {}, { timeoutMs: 1_000 });

    expect(outcome).toEqual({ ok: true, result: { done: true } });
  });

  it('默认响应上限 64KB，超过时返回 ipc.response_too_large 并带 limitBytes', async () => {
    const server = await startServer({
      token: TOKEN,
      operations: [
        createOperationRegistration(echoOperation, () => ({
          ok: true,
          result: { text: 'x'.repeat(CORE_IPC_DEFAULT_RESPONSE_MAX_BYTES + 1) },
        })),
      ],
    });
    const client = createIpcClient({ pipeName: server.pipeName, token: TOKEN });

    const outcome = await client.invoke(echoOperation, { text: 'hi' });

    expectProblem(outcome, IPC_ERROR_CODES.responseTooLarge, 500);
    if (!outcome.ok) {
      expect(outcome.error.context).toMatchObject({
        limitBytes: CORE_IPC_DEFAULT_RESPONSE_MAX_BYTES,
      });
    }
  });

  it('单操作可声明更高响应上限并通过客户端校验', async () => {
    const payload = 'y'.repeat(80 * 1024);
    const server = await startServer({
      token: TOKEN,
      operations: [
        createOperationRegistration(largeOperation, () => ({
          ok: true,
          result: { text: payload },
        })),
      ],
    });
    const client = createIpcClient({ pipeName: server.pipeName, token: TOKEN });

    const outcome = await client.invoke(largeOperation, {});

    expect(outcome).toEqual({ ok: true, result: { text: payload } });
  });
});

describe('ipc 未预期异常脱敏', () => {
  it('处理函数抛出异常返回 ipc.internal_error 且不泄漏消息与堆栈', async () => {
    const secret = 'database-password-at-C:\\private\\secret';
    const server = await startServer({
      token: TOKEN,
      operations: [
        createOperationRegistration(echoOperation, () => {
          throw new Error(secret);
        }),
      ],
    });
    const client = createIpcClient({ pipeName: server.pipeName, token: TOKEN });

    const outcome = await client.invoke(echoOperation, { text: 'hi' });

    expectProblem(outcome, IPC_ERROR_CODES.internalError, 500);
    expect(JSON.stringify(outcome)).not.toContain('database-password');
    expect(JSON.stringify(outcome)).not.toContain('private');
    expect(JSON.stringify(outcome)).not.toContain('stack');
  });

  it('异步拒绝与不符合出参 schema 的结果同样收敛为 ipc.internal_error', async () => {
    const rejectServer = await startServer({
      token: TOKEN,
      operations: [
        createOperationRegistration(echoOperation, () =>
          Promise.reject(new Error('async-secret-detail')),
        ),
      ],
    });
    const rejectClient = createIpcClient({
      pipeName: rejectServer.pipeName,
      token: TOKEN,
    });
    const rejected = await rejectClient.invoke(echoOperation, { text: 'hi' });
    expectProblem(rejected, IPC_ERROR_CODES.internalError, 500);
    expect(JSON.stringify(rejected)).not.toContain('async-secret-detail');

    const invalidOutputServer = await startServer({
      token: TOKEN,
      operations: [
        createOperationRegistration(echoOperation, () => ({
          ok: true,
          result: { text: 42 } as unknown as { text: string },
        })),
      ],
    });
    const invalidOutputClient = createIpcClient({
      pipeName: invalidOutputServer.pipeName,
      token: TOKEN,
    });
    expectProblem(
      await invalidOutputClient.invoke(echoOperation, { text: 'hi' }),
      IPC_ERROR_CODES.internalError,
      500,
    );
  });
});

describe('ipc 客户端响应校验', () => {
  it.each([
    ['空响应', '\n'],
    ['非 JSON 响应', 'not-json\n'],
    ['不符合响应 schema 的 JSON', '{"ok":true}\n'],
    ['响应带未知字段', '{"ok":true,"result":{"text":"ok"},"extra":1}\n'],
    ['出错时缺少 ProblemDetails 字段', '{"ok":false,"error":{"status":500}}\n'],
    ['结果不符合操作出参 schema', '{"ok":true,"result":{"text":1}}\n'],
    [
      '超出操作响应上限',
      `{"ok":true,"result":{"text":"${'x'.repeat(CORE_IPC_DEFAULT_RESPONSE_MAX_BYTES + 1)}"}}\n`,
    ],
  ])('%s 返回 ipc.invalid_response', async (_label, response) => {
    const raw = await startRawPipeServer(() => response);
    const client = createIpcClient({ pipeName: raw.pipeName, token: TOKEN });

    const outcome = await client.invoke(echoOperation, { text: 'hi' });

    expectProblem(outcome, IPC_ERROR_CODES.invalidResponse, 502);
  });

  it('响应在换行前被截断时返回 ipc.invalid_response', async () => {
    const raw = await startRawPipeServer((_line, socket) => {
      socket.end('{"ok":true,"result":{"text":"hi"}}');
      return undefined;
    });
    const client = createIpcClient({ pipeName: raw.pipeName, token: TOKEN });

    const outcome = await client.invoke(echoOperation, { text: 'hi' });

    expectProblem(outcome, IPC_ERROR_CODES.invalidResponse, 502);
  });

  it('连接不存在或提前断开时返回 core.not_running', async () => {
    const missingClient = createIpcClient({
      pipeName: uniquePipeName('missing'),
      token: TOKEN,
    });
    const missing = await missingClient.invoke(echoOperation, { text: 'hi' }, { timeoutMs: 1_000 });
    expectProblem(missing, IPC_ERROR_CODES.coreNotRunning, 503);

    const raw = await startRawPipeServer((_line, socket) => {
      socket.end();
      return undefined;
    });
    const closingClient = createIpcClient({ pipeName: raw.pipeName, token: TOKEN });
    const closed = await closingClient.invoke(echoOperation, { text: 'hi' });
    expectProblem(closed, IPC_ERROR_CODES.coreNotRunning, 503);
    if (!closed.ok) {
      expect(closed.error.context).toMatchObject({ reason: 'connection_closed' });
    }
  });
});
