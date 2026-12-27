import { afterEach, describe, expect, it } from 'vitest';
import type { Socket } from 'node:net';
import { z } from 'zod';
import {
  CORE_PROTOCOL_VERSION,
  defineCoreOperation,
  newUuidV7,
  problemDetailsSchema,
  type CoreEventEnvelope,
} from '@wewant-memory/shared';
import {
  IPC_ERROR_CODES,
  createIpcClient,
  createOperationRegistration,
  startIpcServer,
  type BoundarySecurityPort,
  type IpcEventSource,
  type IpcServer,
} from '../src/index';
import {
  collectEvents,
  createSyntheticEventSource,
  delay,
  startRawPipeServer,
  waitUntil,
  type RawPipeServer,
} from './helpers';

const TOKEN = 'install-token';

const noopSecurity: BoundarySecurityPort = {
  restrictFileToCurrentUser: () => Promise.resolve(),
  restrictNamedPipeToCurrentUser: () => Promise.resolve(),
};

const echoOperation = defineCoreOperation({
  name: 'test.echo',
  kind: 'read',
  capabilities: ['test.echo'],
  input: z.object({ text: z.string() }).strict(),
  output: z.object({ text: z.string() }).strict(),
});

function uniquePipeName(label: string): string {
  return `\\\\.\\pipe\\wewant-memory-ipc-events-${label}-${newUuidV7()}`;
}

const startedServers: IpcServer[] = [];
const rawServers: RawPipeServer[] = [];

async function startRawServer(
  onLine: (requestLine: string, socket: Socket) => void,
): Promise<RawPipeServer> {
  const server = await startRawPipeServer(onLine);
  rawServers.push(server);
  return server;
}

async function startEventServer(eventSource?: IpcEventSource): Promise<IpcServer> {
  const server = await startIpcServer({
    pipeName: uniquePipeName('server'),
    token: TOKEN,
    operations: [
      createOperationRegistration(echoOperation, (params) => ({
        ok: true,
        result: { text: params.text },
      })),
    ],
    security: noopSecurity,
    ...(eventSource === undefined ? {} : { eventSource }),
  });
  startedServers.push(server);
  return server;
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

describe('ipc 事件订阅（真实命名管道 seam）', () => {
  it('确认订阅后按顺序收到事件，seq 单调递增并保留可选标识', async () => {
    const synthetic = createSyntheticEventSource();
    const server = await startEventServer(synthetic.source);
    const client = createIpcClient({ pipeName: server.pipeName, token: TOKEN });

    const { events, subscription, waitForEvents } = collectEvents(client, {});
    try {
      await expect(subscription.ready).resolves.toEqual({
        ok: true,
        result: { subscribed: true },
      });

      const emitted: CoreEventEnvelope[] = [
        { seq: 1, topic: 'run.progress', projectId: 'project-1', data: { phase: 'generate' } },
        { seq: 2, topic: 'run.progress', runId: 'run-1', data: { phase: 'write' } },
        {
          seq: 3,
          topic: 'project.updated',
          projectId: 'project-1',
          runId: 'run-1',
          data: [{ changed: true }],
        },
      ];
      for (const event of emitted) {
        synthetic.emit(event);
      }

      await expect(waitForEvents(3)).resolves.toEqual(emitted);
      expect(events.map((event) => event.seq)).toEqual([1, 2, 3]);
    } finally {
      subscription.close();
    }
  });

  it('按 topics 过滤事件并保持到达顺序', async () => {
    const synthetic = createSyntheticEventSource();
    const server = await startEventServer(synthetic.source);
    const client = createIpcClient({ pipeName: server.pipeName, token: TOKEN });

    const { events, subscription, waitForEvents } = collectEvents(client, {
      topics: ['run.progress', 'project.updated'],
    });
    try {
      await expect(subscription.ready).resolves.toMatchObject({ ok: true });

      synthetic.emit({ seq: 1, topic: 'run.progress', data: { step: 1 } });
      synthetic.emit({ seq: 2, topic: 'knowledge.updated', data: { step: 2 } });
      synthetic.emit({ seq: 3, topic: 'project.updated', data: { step: 3 } });
      synthetic.emit({ seq: 4, topic: 'run.progress', data: { step: 4 } });

      const received = await waitForEvents(3);
      expect(received.map((event) => ({ seq: event.seq, topic: event.topic }))).toEqual([
        { seq: 1, topic: 'run.progress' },
        { seq: 3, topic: 'project.updated' },
        { seq: 4, topic: 'run.progress' },
      ]);
      await delay(50);
      expect(events).toHaveLength(3);
    } finally {
      subscription.close();
    }
  });

  it('新订阅不收到历史事件，多个订阅各自收到后续事件', async () => {
    const synthetic = createSyntheticEventSource();
    const server = await startEventServer(synthetic.source);
    const first = collectEvents(createIpcClient({ pipeName: server.pipeName, token: TOKEN }), {});
    let second: ReturnType<typeof collectEvents> | undefined;
    try {
      await expect(first.subscription.ready).resolves.toMatchObject({ ok: true });
      synthetic.emit({ seq: 1, topic: 'run.progress', data: { step: 1 } });
      await expect(first.waitForEvents(1)).resolves.toEqual([
        { seq: 1, topic: 'run.progress', data: { step: 1 } },
      ]);

      second = collectEvents(createIpcClient({ pipeName: server.pipeName, token: TOKEN }), {});
      await expect(second.subscription.ready).resolves.toMatchObject({ ok: true });
      synthetic.emit({ seq: 2, topic: 'run.progress', data: { step: 2 } });

      await expect(second.waitForEvents(1)).resolves.toEqual([
        { seq: 2, topic: 'run.progress', data: { step: 2 } },
      ]);
      expect(second.events.map((event) => event.seq)).toEqual([2]);
      await expect(first.waitForEvents(2)).resolves.toEqual([
        { seq: 1, topic: 'run.progress', data: { step: 1 } },
        { seq: 2, topic: 'run.progress', data: { step: 2 } },
      ]);
    } finally {
      first.subscription.close();
      second?.subscription.close();
    }
  });

  it('客户端断开连接后服务端退订并结束订阅连接', async () => {
    const synthetic = createSyntheticEventSource();
    const server = await startEventServer(synthetic.source);
    const client = createIpcClient({ pipeName: server.pipeName, token: TOKEN });
    const { events, subscription } = collectEvents(client, {});
    await expect(subscription.ready).resolves.toMatchObject({ ok: true });
    expect(synthetic.listenerCount()).toBe(1);

    subscription.close();
    await subscription.closed;
    await waitUntil(() => synthetic.listenerCount() === 0, 'server-side unsubscribe');
    expect(synthetic.unsubscribeCount()).toBe(1);

    synthetic.emit({ seq: 1, topic: 'run.progress', data: { after: 'close' } });
    await delay(50);
    expect(events).toEqual([]);
  });

  it('关闭服务端结束订阅连接并清理订阅', async () => {
    const synthetic = createSyntheticEventSource();
    const server = await startEventServer(synthetic.source);
    const client = createIpcClient({ pipeName: server.pipeName, token: TOKEN });
    const { subscription } = collectEvents(client, {});
    await expect(subscription.ready).resolves.toMatchObject({ ok: true });
    expect(synthetic.listenerCount()).toBe(1);

    await server.close();

    expect(synthetic.listenerCount()).toBe(0);
    expect(synthetic.unsubscribeCount()).toBe(1);
    await subscription.closed;
    synthetic.emit({ seq: 1, topic: 'run.progress', data: { after: 'close' } });
  });

  it('订阅入参不符合 schema 时以 ProblemDetails 拒绝且不注册监听', async () => {
    const synthetic = createSyntheticEventSource();
    const server = await startEventServer(synthetic.source);
    const client = createIpcClient({ pipeName: server.pipeName, token: TOKEN });

    const bad = client.subscribe({ topics: [] }, () => undefined);
    const outcome = await bad.ready;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(problemDetailsSchema.parse(outcome.error)).toMatchObject({
        status: 400,
        code: IPC_ERROR_CODES.invalidRequest,
      });
    }
    await bad.closed;
    expect(synthetic.listenerCount()).toBe(0);
  });

  it('客户端对不符合契约的订阅确认返回 ipc.invalid_response', async () => {
    const raw = await startRawServer((_line, socket) => {
      socket.end('{"ok":true,"result":{"subscribed":false}}\n');
    });
    const subscription = createIpcClient({ pipeName: raw.pipeName, token: TOKEN }).subscribe(
      {},
      () => undefined,
    );

    const outcome = await subscription.ready;

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(problemDetailsSchema.parse(outcome.error)).toMatchObject({
        status: 502,
        code: IPC_ERROR_CODES.invalidResponse,
      });
    }
    await subscription.closed;
  });

  it('服务端推送非法事件行后客户端结束订阅且不交付事件', async () => {
    const events: CoreEventEnvelope[] = [];
    const raw = await startRawServer((_line, socket) => {
      socket.write('{"ok":true,"result":{"subscribed":true}}\n');
      socket.write('{"type":"event","seq":0,"topic":"run.progress","data":{}}\n');
    });
    const subscription = createIpcClient({ pipeName: raw.pipeName, token: TOKEN }).subscribe(
      {},
      (event) => events.push(event),
    );

    await expect(subscription.ready).resolves.toEqual({
      ok: true,
      result: { subscribed: true },
    });
    await subscription.closed;
    expect(events).toEqual([]);
  });

  it('服务端关闭订阅连接后客户端结束订阅且不自动重连', async () => {
    let connections = 0;
    let latestSocket: Socket | undefined;
    const raw = await startRawServer((_line, socket) => {
      connections += 1;
      latestSocket = socket;
      socket.write('{"ok":true,"result":{"subscribed":true}}\n');
    });
    const subscription = createIpcClient({ pipeName: raw.pipeName, token: TOKEN }).subscribe(
      {},
      () => undefined,
    );
    await expect(subscription.ready).resolves.toMatchObject({ ok: true });

    latestSocket?.end();
    await subscription.closed;
    await delay(50);
    expect(connections).toBe(1);
  });

  it('events.subscribe 是保留方法，不允许作为 core 操作注册', async () => {
    const reservedOperation = defineCoreOperation({
      name: 'events.subscribe',
      kind: 'read',
      capabilities: ['test.reserved'],
      input: z.object({}).strict(),
      output: z.object({}).strict(),
    });

    await expect(
      startIpcServer({
        pipeName: uniquePipeName('reserved'),
        token: TOKEN,
        protocolVersion: CORE_PROTOCOL_VERSION,
        operations: [
          createOperationRegistration(reservedOperation, () => ({ ok: true, result: {} })),
        ],
        security: noopSecurity,
      }),
    ).rejects.toThrow(/reserved/i);
  });
});
