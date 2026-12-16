import { existsSync, readFileSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startCore, type CoreLogger, type CoreRuntime } from '@wewant-memory/core';
import {
  RUNTIME_DESCRIPTOR_FILE_NAME,
  coreIpcResponseSchema,
  problemDetailsSchema,
  runtimeDescriptorSchema,
  type RuntimeDescriptor,
} from '@wewant-memory/shared';
import {
  createGitCliAdapter,
  createRuntimeSecurity,
  createSqliteStorage,
} from '@wewant-memory/adapters';
import {
  createFakeEmbedding,
  createFakeModel,
  createManualClock,
  createTempDir,
} from './support/fixtures';
import { pingCore } from './support/core-ipc-client';
import {
  extractAcesFromSddl,
  getCanonicalCurrentUserAces,
  getCurrentUserSid,
  getFileSddl,
  getNamedPipeSddl,
} from './support/windows-acl';

const tempDirs: string[] = [];
const startedRuntimes: CoreRuntime[] = [];

function makeTempDir(): string {
  const dir = createTempDir('wewant-memory-runtime-boundary-');
  tempDirs.push(dir);
  return dir;
}

function createSilentLogger(): CoreLogger {
  return {
    info: () => undefined,
    error: () => undefined,
  };
}

function createCoreOptions(dataDir: string, logger?: CoreLogger) {
  const clock = createManualClock('2026-12-16T08:00:00.000Z');
  return {
    storage: createSqliteStorage({ dataDir, clock }),
    clock,
    git: createGitCliAdapter(),
    model: createFakeModel(),
    embedding: createFakeEmbedding(),
    runtimeDir: dataDir,
    runtimeSecurity: createRuntimeSecurity(),
    logger: logger ?? createSilentLogger(),
  };
}

function descriptorPath(dataDir: string): string {
  return join(dataDir, RUNTIME_DESCRIPTOR_FILE_NAME);
}

async function startRuntime(dataDir: string): Promise<CoreRuntime> {
  const runtime = await startCore(createCoreOptions(dataDir));
  startedRuntimes.push(runtime);
  return runtime;
}

function readDescriptor(dataDir: string): RuntimeDescriptor {
  const path = descriptorPath(dataDir);
  return runtimeDescriptorSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}

function sendRawPipeRequest(pipeName: string, requestLine: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socket = connect(pipeName);
    let buffer = '';
    socket.on('connect', () => {
      socket.write(`${requestLine}\n`);
    });
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const newlineIndex = buffer.indexOf('\n');
      if (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex);
        socket.destroy();
        resolve(JSON.parse(line));
      }
    });
    socket.on('error', reject);
  });
}

afterEach(async () => {
  for (const runtime of startedRuntimes.splice(0)) {
    if (runtime.state !== 'stopped') {
      try {
        await runtime.stop();
      } catch {
        // 测试失败后的兜底清理
      }
    }
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('core 运行时边界（真实命名管道 seam）', () => {
  it('启动写出仅当前用户可读的 runtime 描述，干净停止删除描述', { timeout: 30_000 }, async () => {
    const dataDir = makeTempDir();
    const runtime = await startRuntime(dataDir);

    const path = descriptorPath(dataDir);
    expect(existsSync(path)).toBe(true);
    const descriptor = readDescriptor(dataDir);
    expect(descriptor.pid).toBe(process.pid);
    expect(descriptor.token.length).toBeGreaterThan(0);
    expect(descriptor.protocolVersion.length).toBeGreaterThan(0);
    expect(descriptor.pipeName.startsWith('\\\\.\\pipe\\')).toBe(true);

    if (process.platform === 'win32') {
      const expectedAces = getCanonicalCurrentUserAces(getCurrentUserSid());
      expect(extractAcesFromSddl(getFileSddl(path))).toBe(expectedAces);
    }

    await runtime.stop();
    expect(existsSync(path)).toBe(false);
  });

  it(
    '管道 DACL 收紧到当前用户，携带安装令牌与匹配协议版本的客户端经命名管道 ping 返回 core 状态',
    { timeout: 30_000 },
    async () => {
      const dataDir = makeTempDir();
      const runtime = await startRuntime(dataDir);

      const descriptor = readDescriptor(dataDir);
      if (process.platform === 'win32') {
        const expectedAces = getCanonicalCurrentUserAces(getCurrentUserSid());
        expect(extractAcesFromSddl(getNamedPipeSddl(descriptor.pipeName))).toBe(expectedAces);
      }

      const endpoint = {
        pipeName: descriptor.pipeName,
        token: descriptor.token,
        protocolVersion: descriptor.protocolVersion,
      };
      const expectedStatus = {
        pid: process.pid,
        protocolVersion: descriptor.protocolVersion,
        schemaVersion: '001_initial',
      };
      await expect(pingCore(endpoint)).resolves.toEqual({ ok: true, result: expectedStatus });
      await expect(pingCore(endpoint)).resolves.toEqual({ ok: true, result: expectedStatus });

      await runtime.stop();
    },
  );

  it('缺失令牌、错误令牌与协议版本不匹配都被明确 ProblemDetails 拒绝，之后仍可正常 ping', async () => {
    const dataDir = makeTempDir();
    const runtime = await startRuntime(dataDir);
    const descriptor = readDescriptor(dataDir);
    const endpoint = {
      pipeName: descriptor.pipeName,
      token: descriptor.token,
      protocolVersion: descriptor.protocolVersion,
    };

    const missingResponse = coreIpcResponseSchema.parse(
      await sendRawPipeRequest(
        descriptor.pipeName,
        JSON.stringify({ protocolVersion: descriptor.protocolVersion, method: 'ping' }),
      ),
    );
    expect(missingResponse.ok).toBe(false);
    if (!missingResponse.ok) {
      expect(missingResponse.error).toMatchObject({
        status: 401,
        code: 'ipc.token_missing',
      });
      expect(missingResponse.error.title.length).toBeGreaterThan(0);
    }

    const emptyToken = await pingCore({ ...endpoint, token: '' });
    expect(emptyToken.ok).toBe(false);
    if (!emptyToken.ok) {
      expect(problemDetailsSchema.parse(emptyToken.error)).toMatchObject({
        status: 401,
        code: 'ipc.token_missing',
      });
    }

    const wrongToken = await pingCore({ ...endpoint, token: 'not-the-install-token' });
    expect(wrongToken.ok).toBe(false);
    if (!wrongToken.ok) {
      expect(problemDetailsSchema.parse(wrongToken.error)).toMatchObject({
        status: 401,
        code: 'ipc.token_invalid',
      });
    }

    const mismatched = await pingCore({ ...endpoint, protocolVersion: '999' });
    expect(mismatched.ok).toBe(false);
    if (!mismatched.ok) {
      expect(problemDetailsSchema.parse(mismatched.error)).toMatchObject({
        status: 400,
        code: 'ipc.protocol_version_mismatch',
        context: {
          expected: descriptor.protocolVersion,
          received: '999',
        },
      });
    }

    await expect(pingCore(endpoint)).resolves.toMatchObject({ ok: true });
    await runtime.stop();
  });

  it('干净停止后 runtime 描述已删除，继续连接返回 core 未运行的 ProblemDetails', async () => {
    const dataDir = makeTempDir();
    const runtime = await startRuntime(dataDir);
    const descriptor = readDescriptor(dataDir);
    const endpoint = {
      pipeName: descriptor.pipeName,
      token: descriptor.token,
      protocolVersion: descriptor.protocolVersion,
    };
    await expect(pingCore(endpoint)).resolves.toMatchObject({ ok: true });

    await runtime.stop();
    expect(existsSync(descriptorPath(dataDir))).toBe(false);

    const stopped = await pingCore(endpoint);
    expect(stopped.ok).toBe(false);
    if (!stopped.ok) {
      expect(problemDetailsSchema.parse(stopped.error)).toMatchObject({
        status: 503,
        code: 'core.not_running',
      });
      expect(typeof stopped.error.context['reason']).toBe('string');
    }
  });

  it('非法请求与未知方法同样以 ProblemDetails 拒绝', async () => {
    const dataDir = makeTempDir();
    const runtime = await startRuntime(dataDir);
    const descriptor = readDescriptor(dataDir);

    const invalidJson = coreIpcResponseSchema.parse(
      await sendRawPipeRequest(descriptor.pipeName, '{not-json'),
    );
    expect(invalidJson.ok).toBe(false);
    if (!invalidJson.ok) {
      expect(invalidJson.error).toMatchObject({
        status: 400,
        code: 'ipc.invalid_request',
      });
    }

    const unknownMethod = coreIpcResponseSchema.parse(
      await sendRawPipeRequest(
        descriptor.pipeName,
        JSON.stringify({
          protocolVersion: descriptor.protocolVersion,
          method: 'reboot',
          token: descriptor.token,
        }),
      ),
    );
    expect(unknownMethod.ok).toBe(false);
    if (!unknownMethod.ok) {
      expect(unknownMethod.error).toMatchObject({
        status: 404,
        code: 'ipc.method_not_found',
      });
    }

    await runtime.stop();
  });

  it('同一次安装重启后复用安装令牌并重建 runtime 描述', async () => {
    const dataDir = makeTempDir();
    const first = await startRuntime(dataDir);
    const firstDescriptor = readDescriptor(dataDir);
    await first.stop();

    const second = await startRuntime(dataDir);
    const secondDescriptor = readDescriptor(dataDir);
    expect(secondDescriptor.token).toBe(firstDescriptor.token);
    expect(secondDescriptor.pid).toBe(process.pid);
    await expect(
      pingCore({
        pipeName: secondDescriptor.pipeName,
        token: secondDescriptor.token,
        protocolVersion: secondDescriptor.protocolVersion,
      }),
    ).resolves.toMatchObject({ ok: true });
    await second.stop();
  });
});
