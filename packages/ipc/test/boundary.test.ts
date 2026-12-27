import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CORE_PROTOCOL_VERSION,
  defineCoreOperation,
  problemDetailsSchema,
  uuidV7Schema,
  type CoreOperationOutcome,
} from '@wewant-memory/shared';
import {
  IPC_ERROR_CODES,
  INSTALL_TOKEN_FILE_NAME,
  RUNTIME_DESCRIPTOR_FILE_NAME,
  RUNTIME_DIR_ENV,
  createIpcClient,
  createOperationRegistration,
  createPipeName,
  discoverRuntimeDescriptor,
  ensureInstallToken,
  readRuntimeDescriptor,
  removeRuntimeDescriptor,
  resolveRuntimeDir,
  runtimeDescriptorSchema,
  startIpcBoundary,
  writeRuntimeDescriptor,
  type BoundarySecurityPort,
  type IpcBoundary,
  type IpcEventSource,
  type RuntimeDescriptor,
} from '../src/index';
import { collectEvents, createSyntheticEventSource, delay } from './helpers';

interface SecurityCall {
  readonly kind: 'file' | 'pipe';
  readonly target: string;
  readonly descriptorExisted: boolean;
}

const tempDirs: string[] = [];
const boundaries: IpcBoundary[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wewant-memory-ipc-boundary-'));
  tempDirs.push(dir);
  return dir;
}

function descriptorPath(runtimeDir: string): string {
  return join(runtimeDir, RUNTIME_DESCRIPTOR_FILE_NAME);
}

function tokenPath(runtimeDir: string): string {
  return join(runtimeDir, INSTALL_TOKEN_FILE_NAME);
}

function createRecordingSecurity(runtimeDir: string): {
  port: BoundarySecurityPort;
  calls: SecurityCall[];
} {
  const calls: SecurityCall[] = [];
  const record = (kind: SecurityCall['kind'], target: string): void => {
    calls.push({
      kind,
      target,
      descriptorExisted: existsSync(descriptorPath(runtimeDir)),
    });
  };
  return {
    calls,
    port: {
      restrictFileToCurrentUser: (filePath) => {
        record('file', filePath);
        return Promise.resolve();
      },
      restrictNamedPipeToCurrentUser: (pipeName) => {
        record('pipe', pipeName);
        return Promise.resolve();
      },
    },
  };
}

const echoOperation = defineCoreOperation({
  name: 'test.echo',
  kind: 'read',
  capabilities: ['test.echo'],
  input: z.object({ text: z.string() }).strict(),
  output: z.object({ text: z.string() }).strict(),
});

function echoRegistration() {
  return createOperationRegistration(echoOperation, (params) => ({
    ok: true,
    result: { text: params.text },
  }));
}

async function startBoundary(
  runtimeDir: string,
  security: BoundarySecurityPort,
  eventSource?: IpcEventSource,
): Promise<IpcBoundary> {
  const boundary = await startIpcBoundary({
    runtimeDir,
    security,
    operations: [echoRegistration()],
    ...(eventSource === undefined ? {} : { eventSource }),
  });
  boundaries.push(boundary);
  return boundary;
}

function expectProblemOutcome(
  outcome: CoreOperationOutcome<unknown>,
  expected: { code: string; status: number; context?: Record<string, unknown> },
): void {
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) {
    expect(problemDetailsSchema.parse(outcome.error)).toMatchObject(expected);
  }
}

afterEach(async () => {
  for (const boundary of boundaries.splice(0)) {
    try {
      await boundary.close();
    } catch {
      // 测试失败后的兜底清理
    }
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('ipc 运行时目录解析', () => {
  it('优先使用显式设置的运行时目录环境变量', () => {
    const configured = join('C:', 'temp', 'custom-runtime');
    expect(
      resolveRuntimeDir({
        [RUNTIME_DIR_ENV]: configured,
        LOCALAPPDATA: join('C:', 'Users', 'tester', 'AppData', 'Local'),
      }),
    ).toBe(configured);
  });

  it('默认使用 LOCALAPPDATA 下的 wewant-memory 目录', () => {
    const localAppData = join('C:', 'Users', 'tester', 'AppData', 'Local');
    expect(resolveRuntimeDir({ LOCALAPPDATA: localAppData })).toBe(
      join(localAppData, 'wewant-memory'),
    );
  });

  it('缺少 LOCALAPPDATA 时回退到用户目录下的 AppData/Local', () => {
    expect(resolveRuntimeDir({})).toBe(join(homedir(), 'AppData', 'Local', 'wewant-memory'));
  });

  it('把空的环境变量覆盖视为未设置', () => {
    const localAppData = join('C:', 'Users', 'tester', 'AppData', 'Local');
    expect(resolveRuntimeDir({ [RUNTIME_DIR_ENV]: '', LOCALAPPDATA: localAppData })).toBe(
      join(localAppData, 'wewant-memory'),
    );
  });
});

describe('ipc 运行时描述契约与命名管道命名', () => {
  it('接受合法 runtime 描述并拒绝非法形状', () => {
    const validDescriptor = {
      pipeName: '\\\\.\\pipe\\wewant-memory',
      pid: 4321,
      token: 'install-token',
      protocolVersion: '1',
    };
    expect(runtimeDescriptorSchema.parse(validDescriptor)).toEqual(validDescriptor);
    expect(RUNTIME_DESCRIPTOR_FILE_NAME).toBe('runtime.json');

    const invalid: unknown[] = [
      { ...validDescriptor, pipeName: '' },
      { ...validDescriptor, pid: 0 },
      { ...validDescriptor, pid: 1.5 },
      { ...validDescriptor, token: '' },
      { ...validDescriptor, protocolVersion: '' },
      { ...validDescriptor, extra: true },
      null,
    ];
    for (const value of invalid) {
      expect(runtimeDescriptorSchema.safeParse(value).success).toBe(false);
    }
  });

  it('生成带 UUIDv7 的唯一命名管道名', () => {
    const first = createPipeName();
    const second = createPipeName();
    const prefix = '\\\\.\\pipe\\wewant-memory-';
    expect(first.startsWith(prefix)).toBe(true);
    expect(first).not.toBe(second);
    expect(uuidV7Schema.safeParse(first.slice(prefix.length)).success).toBe(true);
  });
});

describe('ipc 安装令牌', () => {
  it('首次生成并持久化安装令牌，随后复用同一个令牌', async () => {
    const runtimeDir = makeTempDir();
    const recording = createRecordingSecurity(runtimeDir);

    const first = await ensureInstallToken(runtimeDir, recording.port);
    const second = await ensureInstallToken(runtimeDir, recording.port);

    expect(first.length).toBeGreaterThan(0);
    expect(second).toBe(first);
    expect(readFileSync(tokenPath(runtimeDir), 'utf8').trim()).toBe(first);
    expect(recording.calls.some((call) => call.kind === 'file')).toBe(true);
  });

  it('已有安装令牌文件时复用并重新收紧文件 ACL', async () => {
    const runtimeDir = makeTempDir();
    const recording = createRecordingSecurity(runtimeDir);
    writeFileSync(tokenPath(runtimeDir), '  existing-token  \n', 'utf8');

    const token = await ensureInstallToken(runtimeDir, recording.port);

    expect(token).toBe('existing-token');
    expect(readFileSync(tokenPath(runtimeDir), 'utf8')).toBe('  existing-token  \n');
    expect(recording.calls).toContainEqual(
      expect.objectContaining({ kind: 'file', target: tokenPath(runtimeDir) }),
    );
  });
});

describe('ipc runtime 描述读写与原子替换', () => {
  const descriptor: RuntimeDescriptor = {
    pipeName: '\\\\.\\pipe\\wewant-memory-test',
    pid: 4321,
    token: 'install-token',
    protocolVersion: CORE_PROTOCOL_VERSION,
  };

  it('写出描述后可读回，重复写出原子替换且不残留临时文件', async () => {
    const runtimeDir = makeTempDir();
    const recording = createRecordingSecurity(runtimeDir);

    await writeRuntimeDescriptor(runtimeDir, descriptor, recording.port);
    await expect(readRuntimeDescriptor(runtimeDir)).resolves.toEqual(descriptor);

    const replaced = { ...descriptor, pid: 8765 };
    await writeRuntimeDescriptor(runtimeDir, replaced, recording.port);

    await expect(readRuntimeDescriptor(runtimeDir)).resolves.toEqual(replaced);
    expect(readdirSync(runtimeDir)).toEqual([RUNTIME_DESCRIPTOR_FILE_NAME]);
  });

  it('非法描述在写出前被拒绝，不留下描述或临时文件', async () => {
    const runtimeDir = makeTempDir();
    const recording = createRecordingSecurity(runtimeDir);
    const invalidDescriptor: RuntimeDescriptor = { ...descriptor, pid: 0 };

    await expect(
      writeRuntimeDescriptor(runtimeDir, invalidDescriptor, recording.port),
    ).rejects.toThrow();

    expect(existsSync(descriptorPath(runtimeDir))).toBe(false);
    expect(readdirSync(runtimeDir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('删除描述仅在 pid 与 token 都匹配时发生', async () => {
    const runtimeDir = makeTempDir();
    const recording = createRecordingSecurity(runtimeDir);

    await writeRuntimeDescriptor(runtimeDir, descriptor, recording.port);
    await removeRuntimeDescriptor(runtimeDir, { pid: descriptor.pid + 1, token: descriptor.token });
    expect(existsSync(descriptorPath(runtimeDir))).toBe(true);

    await removeRuntimeDescriptor(runtimeDir, { pid: descriptor.pid, token: 'other-token' });
    expect(existsSync(descriptorPath(runtimeDir))).toBe(true);

    await removeRuntimeDescriptor(runtimeDir, { pid: descriptor.pid, token: descriptor.token });
    expect(existsSync(descriptorPath(runtimeDir))).toBe(false);

    await expect(
      removeRuntimeDescriptor(runtimeDir, { pid: descriptor.pid, token: descriptor.token }),
    ).resolves.toBeUndefined();
  });

  it('无法解析的描述不会被误删除', async () => {
    const runtimeDir = makeTempDir();
    writeFileSync(descriptorPath(runtimeDir), '{broken', 'utf8');

    await removeRuntimeDescriptor(runtimeDir, { pid: 1, token: 'team-token' });

    expect(readFileSync(descriptorPath(runtimeDir), 'utf8')).toBe('{broken');
  });
});

describe('ipc 运行时描述发现', () => {
  const descriptor: RuntimeDescriptor = {
    pipeName: '\\\\.\\pipe\\wewant-memory-discovery',
    pid: 4321,
    token: 'install-token',
    protocolVersion: CORE_PROTOCOL_VERSION,
  };

  it('读取合法 runtime 描述并返回端点信息', async () => {
    const runtimeDir = makeTempDir();
    writeFileSync(descriptorPath(runtimeDir), JSON.stringify(descriptor), 'utf8');

    await expect(discoverRuntimeDescriptor(runtimeDir)).resolves.toEqual({
      ok: true,
      result: descriptor,
    });
  });

  it('描述缺失时返回 core.not_running 与 runtime_descriptor_missing', async () => {
    const runtimeDir = makeTempDir();

    expectProblemOutcome(await discoverRuntimeDescriptor(runtimeDir), {
      status: 503,
      code: IPC_ERROR_CODES.coreNotRunning,
      context: { reason: 'runtime_descriptor_missing' },
    });
  });

  it('描述不可读时返回 core.not_running 与 runtime_descriptor_unreadable', async () => {
    const runtimeDir = makeTempDir();
    mkdirSync(descriptorPath(runtimeDir));

    const outcome = await discoverRuntimeDescriptor(runtimeDir);

    expectProblemOutcome(outcome, {
      status: 503,
      code: IPC_ERROR_CODES.coreNotRunning,
      context: { reason: 'runtime_descriptor_unreadable' },
    });
    if (!outcome.ok) {
      expect(typeof outcome.error.context['errorCode']).toBe('string');
    }
  });

  it.each([
    ['非 JSON', '{not-json'],
    ['不符合描述 schema', '{"pipeName":""}'],
  ])('描述为%s时返回 ipc.invalid_response 与 runtime_descriptor_invalid', async (_label, raw) => {
    const runtimeDir = makeTempDir();
    writeFileSync(descriptorPath(runtimeDir), raw, 'utf8');

    expectProblemOutcome(await discoverRuntimeDescriptor(runtimeDir), {
      status: 502,
      code: IPC_ERROR_CODES.invalidResponse,
      context: { reason: 'runtime_descriptor_invalid' },
    });
  });
});

describe('ipc 边界启动助手', () => {
  it(
    '先收紧管道 ACL 再写出描述，注入的测试操作可经真实管道调用，干净停止删除描述',
    { timeout: 30_000 },
    async () => {
      const runtimeDir = makeTempDir();
      const recording = createRecordingSecurity(runtimeDir);

      const boundary = await startBoundary(runtimeDir, recording.port);

      const descriptor = await readRuntimeDescriptor(runtimeDir);
      expect(descriptor).toEqual({
        pipeName: boundary.pipeName,
        pid: process.pid,
        token: boundary.token,
        protocolVersion: CORE_PROTOCOL_VERSION,
      });

      const pipeIndex = recording.calls.findIndex((call) => call.kind === 'pipe');
      const descriptorFileIndex = recording.calls.findIndex(
        (call) => call.kind === 'file' && call.target.includes(`${RUNTIME_DESCRIPTOR_FILE_NAME}.`),
      );
      expect(pipeIndex).toBeGreaterThanOrEqual(0);
      expect(descriptorFileIndex).toBeGreaterThan(pipeIndex);
      const pipeCall = recording.calls[pipeIndex];
      expect(pipeCall).toMatchObject({
        target: boundary.pipeName,
        descriptorExisted: false,
      });

      const client = createIpcClient({
        pipeName: descriptor.pipeName,
        token: descriptor.token,
      });
      await expect(client.invoke(echoOperation, { text: 'hello' })).resolves.toEqual({
        ok: true,
        result: { text: 'hello' },
      });

      await boundary.close();
      expect(existsSync(descriptorPath(runtimeDir))).toBe(false);
    },
  );

  it(
    '真实管道拒绝缺失令牌、错误令牌与协议版本不匹配，之后仍可正常调用',
    { timeout: 30_000 },
    async () => {
      const runtimeDir = makeTempDir();
      const recording = createRecordingSecurity(runtimeDir);
      const boundary = await startBoundary(runtimeDir, recording.port);
      const descriptor = await readRuntimeDescriptor(runtimeDir);

      const endpoint = { pipeName: descriptor.pipeName, token: descriptor.token };
      expectProblemOutcome(
        await createIpcClient({ ...endpoint, token: '' }).invoke(echoOperation, { text: 'hi' }),
        { status: 401, code: IPC_ERROR_CODES.tokenMissing },
      );
      expectProblemOutcome(
        await createIpcClient({ ...endpoint, token: 'wrong-token' }).invoke(echoOperation, {
          text: 'hi',
        }),
        { status: 401, code: IPC_ERROR_CODES.tokenInvalid },
      );
      expectProblemOutcome(
        await createIpcClient({ ...endpoint, protocolVersion: '999' }).invoke(echoOperation, {
          text: 'hi',
        }),
        {
          status: 400,
          code: IPC_ERROR_CODES.protocolVersionMismatch,
          context: { expected: descriptor.protocolVersion, received: '999' },
        },
      );

      await expect(
        createIpcClient(endpoint).invoke(echoOperation, { text: 'still-works' }),
      ).resolves.toEqual({ ok: true, result: { text: 'still-works' } });

      await boundary.close();
    },
  );

  it('同安装重启复用安装令牌、换新管道名并重建描述', { timeout: 30_000 }, async () => {
    const runtimeDir = makeTempDir();
    const recording = createRecordingSecurity(runtimeDir);

    const first = await startBoundary(runtimeDir, recording.port);
    const firstDescriptor = await readRuntimeDescriptor(runtimeDir);
    await first.close();
    expect(existsSync(descriptorPath(runtimeDir))).toBe(false);
    expect(existsSync(tokenPath(runtimeDir))).toBe(true);

    const second = await startBoundary(runtimeDir, recording.port);
    const secondDescriptor = await readRuntimeDescriptor(runtimeDir);

    expect(secondDescriptor.token).toBe(firstDescriptor.token);
    expect(secondDescriptor.pipeName).not.toBe(firstDescriptor.pipeName);
    expect(secondDescriptor.pid).toBe(process.pid);
    expect(secondDescriptor.protocolVersion).toBe(CORE_PROTOCOL_VERSION);
    await expect(
      createIpcClient({
        pipeName: secondDescriptor.pipeName,
        token: secondDescriptor.token,
      }).invoke(echoOperation, { text: 'restarted' }),
    ).resolves.toEqual({ ok: true, result: { text: 'restarted' } });

    await second.close();
    expect(existsSync(descriptorPath(runtimeDir))).toBe(false);
  });

  it('干净停止仅在描述 pid 与 token 仍属于本实例时删除描述', async () => {
    const expectKept = async (
      mutate: (descriptor: RuntimeDescriptor) => RuntimeDescriptor,
    ): Promise<void> => {
      const runtimeDir = makeTempDir();
      const recording = createRecordingSecurity(runtimeDir);
      const boundary = await startBoundary(runtimeDir, recording.port);
      const foreign = mutate(await readRuntimeDescriptor(runtimeDir));
      writeFileSync(descriptorPath(runtimeDir), JSON.stringify(foreign), 'utf8');

      await boundary.close();

      expect(JSON.parse(readFileSync(descriptorPath(runtimeDir), 'utf8'))).toEqual(foreign);
    };

    await expectKept((descriptor) => ({ ...descriptor, pid: descriptor.pid + 1 }));
    await expectKept((descriptor) => ({ ...descriptor, token: 'other-install-token' }));
  });

  it('收紧管道 ACL 失败时不写出描述', async () => {
    const runtimeDir = makeTempDir();
    const port: BoundarySecurityPort = {
      restrictFileToCurrentUser: () => Promise.resolve(),
      restrictNamedPipeToCurrentUser: () => Promise.reject(new Error('pipe acl failed')),
    };

    await expect(startBoundary(runtimeDir, port)).rejects.toThrow('pipe acl failed');

    expect(existsSync(descriptorPath(runtimeDir))).toBe(false);
  });

  it('写出描述失败时关闭管道并清理临时文件', async () => {
    const runtimeDir = makeTempDir();
    const capturedPipes: string[] = [];
    const port: BoundarySecurityPort = {
      restrictFileToCurrentUser: (filePath) =>
        filePath.includes(RUNTIME_DESCRIPTOR_FILE_NAME)
          ? Promise.reject(new Error('descriptor acl failed'))
          : Promise.resolve(),
      restrictNamedPipeToCurrentUser: (pipeName) => {
        capturedPipes.push(pipeName);
        return Promise.resolve();
      },
    };

    await expect(startBoundary(runtimeDir, port)).rejects.toThrow('descriptor acl failed');

    expect(existsSync(descriptorPath(runtimeDir))).toBe(false);
    expect(readdirSync(runtimeDir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    const capturedPipeName = capturedPipes[0];
    expect(capturedPipeName).toBeDefined();
    if (capturedPipeName !== undefined) {
      const token = readFileSync(tokenPath(runtimeDir), 'utf8').trim();
      expectProblemOutcome(
        await createIpcClient({ pipeName: capturedPipeName, token }).invoke(echoOperation, {
          text: 'after-close',
        }),
        { status: 503, code: IPC_ERROR_CODES.coreNotRunning },
      );
    }
  });
});

describe('ipc 边界事件订阅', () => {
  it(
    '拒绝令牌缺失/错误、协议版本不匹配与非法订阅请求，合法订阅收到注入事件源的事件',
    { timeout: 30_000 },
    async () => {
      const runtimeDir = makeTempDir();
      const recording = createRecordingSecurity(runtimeDir);
      const synthetic = createSyntheticEventSource();
      const boundary = await startBoundary(runtimeDir, recording.port, synthetic.source);
      const descriptor = await readRuntimeDescriptor(runtimeDir);
      const endpoint = { pipeName: descriptor.pipeName, token: descriptor.token };

      const missing = createIpcClient({ ...endpoint, token: '' }).subscribe({}, () => undefined);
      expectProblemOutcome(await missing.ready, {
        status: 401,
        code: IPC_ERROR_CODES.tokenMissing,
      });
      await missing.closed;

      const wrong = createIpcClient({ ...endpoint, token: 'wrong-token' }).subscribe(
        {},
        () => undefined,
      );
      expectProblemOutcome(await wrong.ready, {
        status: 401,
        code: IPC_ERROR_CODES.tokenInvalid,
      });
      await wrong.closed;

      const mismatch = createIpcClient({ ...endpoint, protocolVersion: '999' }).subscribe(
        {},
        () => undefined,
      );
      expectProblemOutcome(await mismatch.ready, {
        status: 400,
        code: IPC_ERROR_CODES.protocolVersionMismatch,
        context: { expected: descriptor.protocolVersion, received: '999' },
      });
      await mismatch.closed;

      const invalidTopics = createIpcClient(endpoint).subscribe({ topics: [] }, () => undefined);
      expectProblemOutcome(await invalidTopics.ready, {
        status: 400,
        code: IPC_ERROR_CODES.invalidRequest,
      });
      await invalidTopics.closed;
      expect(synthetic.listenerCount()).toBe(0);

      const { events, subscription, waitForEvents } = collectEvents(createIpcClient(endpoint), {});
      await expect(subscription.ready).resolves.toEqual({
        ok: true,
        result: { subscribed: true },
      });
      expect(synthetic.listenerCount()).toBe(1);

      synthetic.emit({ seq: 1, topic: 'run.progress', data: { phase: 'generate' } });
      await expect(waitForEvents(1)).resolves.toEqual([
        { seq: 1, topic: 'run.progress', data: { phase: 'generate' } },
      ]);
      expect(events).toHaveLength(1);

      subscription.close();
      await boundary.close();
    },
  );

  it('关闭边界时退订并结束所有订阅连接', { timeout: 30_000 }, async () => {
    const runtimeDir = makeTempDir();
    const recording = createRecordingSecurity(runtimeDir);
    const synthetic = createSyntheticEventSource();
    const boundary = await startBoundary(runtimeDir, recording.port, synthetic.source);
    const descriptor = await readRuntimeDescriptor(runtimeDir);
    const endpoint = { pipeName: descriptor.pipeName, token: descriptor.token };

    const first = collectEvents(createIpcClient(endpoint), {});
    const second = collectEvents(createIpcClient(endpoint), {});
    await expect(first.subscription.ready).resolves.toMatchObject({ ok: true });
    await expect(second.subscription.ready).resolves.toMatchObject({ ok: true });
    expect(synthetic.listenerCount()).toBe(2);

    synthetic.emit({ seq: 1, topic: 'run.progress', data: { phase: 'start' } });
    await expect(first.waitForEvents(1)).resolves.toEqual([
      { seq: 1, topic: 'run.progress', data: { phase: 'start' } },
    ]);
    await expect(second.waitForEvents(1)).resolves.toEqual([
      { seq: 1, topic: 'run.progress', data: { phase: 'start' } },
    ]);

    await boundary.close();

    expect(synthetic.listenerCount()).toBe(0);
    expect(synthetic.unsubscribeCount()).toBe(2);
    await first.subscription.closed;
    await second.subscription.closed;

    synthetic.emit({ seq: 2, topic: 'run.progress', data: { phase: 'end' } });
    await delay(50);
    expect(first.events).toHaveLength(1);
    expect(second.events).toHaveLength(1);
  });
});
