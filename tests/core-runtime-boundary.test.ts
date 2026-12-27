import { existsSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  IPC_ERROR_CODES,
  createIpcClient,
  ipcResponseSchema,
  type IpcClient,
} from '@wewant-memory/ipc';
import {
  APP_VERSION,
  CORE_PROTOCOL_VERSION,
  pingOperation,
  problemDetailsSchema,
  type CoreOperationOutcome,
} from '@wewant-memory/shared';
import { startCoreHost, type CoreHost } from './support/core-host';
import { createTempDir } from './support/fixtures';
import { descriptorPath, readDescriptor } from './support/runtime';
import {
  extractAcesFromSddl,
  getCanonicalCurrentUserAces,
  getCurrentUserSid,
  getFileSddl,
  getNamedPipeSddl,
} from './support/windows-acl';

const tempDirs: string[] = [];
const startedHosts: CoreHost[] = [];

function makeTempDir(): string {
  const dir = createTempDir('wewant-memory-runtime-boundary-');
  tempDirs.push(dir);
  return dir;
}

async function startHost(dataDir: string): Promise<CoreHost> {
  const host = await startCoreHost({ runtimeDir: dataDir });
  startedHosts.push(host);
  return host;
}

function createClient(endpoint: {
  pipeName: string;
  token: string;
  protocolVersion?: string;
}): IpcClient {
  return createIpcClient(endpoint);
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
  for (const host of startedHosts.splice(0)) {
    try {
      await host.stop();
    } catch {
      // 测试失败后的兜底清理
    }
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('core 运行时边界（core + ipc 边界 × 真实命名管道 seam）', () => {
  it(
    '经真实命名管道 ping 返回协议、应用、schema 版本与操作清单，描述与管道 ACL 仅当前用户，停止删除描述',
    { timeout: 30_000 },
    async () => {
      const dataDir = makeTempDir();
      const host = await startHost(dataDir);

      const path = descriptorPath(dataDir);
      expect(existsSync(path)).toBe(true);
      const descriptor = readDescriptor(dataDir);
      expect(descriptor.pid).toBe(process.pid);
      expect(descriptor.token.length).toBeGreaterThan(0);
      expect(descriptor.protocolVersion).toBe(CORE_PROTOCOL_VERSION);
      expect(descriptor.pipeName.startsWith('\\\\.\\pipe\\')).toBe(true);
      if (process.platform === 'win32') {
        const expectedAces = getCanonicalCurrentUserAces(getCurrentUserSid());
        expect(extractAcesFromSddl(getFileSddl(path))).toBe(expectedAces);
        expect(extractAcesFromSddl(getNamedPipeSddl(descriptor.pipeName))).toBe(expectedAces);
      }

      const client = createClient(descriptor);
      const expectedPingResult = {
        pid: process.pid,
        protocolVersion: descriptor.protocolVersion,
        appVersion: APP_VERSION,
        schemaVersion: '001_initial',
        operations: ['ping'],
      };
      await expect(client.invoke(pingOperation, {})).resolves.toEqual({
        ok: true,
        result: expectedPingResult,
      });
      await expect(client.invoke(pingOperation, {})).resolves.toEqual({
        ok: true,
        result: expectedPingResult,
      });

      await host.stop();
      expect(existsSync(path)).toBe(false);
    },
  );

  it(
    '缺失令牌、错误令牌、协议版本不匹配、非法请求与未知方法都被明确 ProblemDetails 拒绝，之后仍可正常 ping',
    { timeout: 30_000 },
    async () => {
      const dataDir = makeTempDir();
      const host = await startHost(dataDir);
      const descriptor = readDescriptor(dataDir);
      const endpoint = {
        pipeName: descriptor.pipeName,
        token: descriptor.token,
        protocolVersion: descriptor.protocolVersion,
      };

      const missingResponse = ipcResponseSchema.parse(
        await sendRawPipeRequest(
          descriptor.pipeName,
          JSON.stringify({
            protocolVersion: descriptor.protocolVersion,
            method: 'ping',
            requestId: 'req-raw-1',
            params: {},
          }),
        ),
      );
      expect(missingResponse.ok).toBe(false);
      if (!missingResponse.ok) {
        expect(missingResponse.error).toMatchObject({
          status: 401,
          code: IPC_ERROR_CODES.tokenMissing,
        });
        expect(missingResponse.error.title.length).toBeGreaterThan(0);
      }

      expectProblemOutcome(
        await createClient({ ...endpoint, token: '' }).invoke(pingOperation, {}),
        {
          status: 401,
          code: IPC_ERROR_CODES.tokenMissing,
        },
      );
      expectProblemOutcome(
        await createClient({ ...endpoint, token: 'not-the-install-token' }).invoke(
          pingOperation,
          {},
        ),
        {
          status: 401,
          code: IPC_ERROR_CODES.tokenInvalid,
        },
      );
      expectProblemOutcome(
        await createClient({ ...endpoint, protocolVersion: '999' }).invoke(pingOperation, {}),
        {
          status: 400,
          code: IPC_ERROR_CODES.protocolVersionMismatch,
          context: {
            expected: descriptor.protocolVersion,
            received: '999',
          },
        },
      );

      const invalidJson = ipcResponseSchema.parse(
        await sendRawPipeRequest(descriptor.pipeName, '{not-json'),
      );
      expect(invalidJson.ok).toBe(false);
      if (!invalidJson.ok) {
        expect(invalidJson.error).toMatchObject({
          status: 400,
          code: IPC_ERROR_CODES.invalidRequest,
        });
      }

      const unknownMethod = ipcResponseSchema.parse(
        await sendRawPipeRequest(
          descriptor.pipeName,
          JSON.stringify({
            protocolVersion: descriptor.protocolVersion,
            method: 'reboot',
            token: descriptor.token,
            requestId: 'req-raw-2',
            params: {},
          }),
        ),
      );
      expect(unknownMethod.ok).toBe(false);
      if (!unknownMethod.ok) {
        expect(unknownMethod.error).toMatchObject({
          status: 404,
          code: IPC_ERROR_CODES.methodNotFound,
        });
      }

      await expect(createClient(endpoint).invoke(pingOperation, {})).resolves.toMatchObject({
        ok: true,
      });
      await host.stop();
    },
  );

  it('干净停止后 runtime 描述已删除，继续连接返回 core 未运行的 ProblemDetails', async () => {
    const dataDir = makeTempDir();
    const host = await startHost(dataDir);
    const descriptor = readDescriptor(dataDir);
    const endpoint = {
      pipeName: descriptor.pipeName,
      token: descriptor.token,
      protocolVersion: descriptor.protocolVersion,
    };
    await expect(createClient(endpoint).invoke(pingOperation, {})).resolves.toMatchObject({
      ok: true,
    });

    await host.stop();
    expect(existsSync(descriptorPath(dataDir))).toBe(false);

    const stopped = await createClient(endpoint).invoke(pingOperation, {});
    expect(stopped.ok).toBe(false);
    if (!stopped.ok) {
      expect(problemDetailsSchema.parse(stopped.error)).toMatchObject({
        status: 503,
        code: 'core.not_running',
      });
      expect(typeof stopped.error.context['reason']).toBe('string');
    }
  });

  it('同一次安装重启后复用安装令牌、换新管道名并重建 runtime 描述', async () => {
    const dataDir = makeTempDir();
    const first = await startHost(dataDir);
    const firstDescriptor = readDescriptor(dataDir);
    await first.stop();

    const second = await startHost(dataDir);
    const secondDescriptor = readDescriptor(dataDir);
    expect(secondDescriptor.token).toBe(firstDescriptor.token);
    expect(secondDescriptor.pipeName).not.toBe(firstDescriptor.pipeName);
    expect(secondDescriptor.pid).toBe(process.pid);
    await expect(
      createClient({
        pipeName: secondDescriptor.pipeName,
        token: secondDescriptor.token,
        protocolVersion: secondDescriptor.protocolVersion,
      }).invoke(pingOperation, {}),
    ).resolves.toMatchObject({
      ok: true,
      result: { pid: process.pid, operations: ['ping'] },
    });
    await second.stop();
  });
});
