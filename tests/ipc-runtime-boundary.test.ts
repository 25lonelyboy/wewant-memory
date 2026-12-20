import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRuntimeSecurity } from '@wewant-memory/adapters';
import {
  IPC_ERROR_CODES,
  INSTALL_TOKEN_FILE_NAME,
  RUNTIME_DESCRIPTOR_FILE_NAME,
  createIpcClient,
  createOperationRegistration,
  readRuntimeDescriptor,
  startIpcBoundary,
  type IpcBoundary,
} from '@wewant-memory/ipc';
import {
  APP_VERSION,
  CORE_PROTOCOL_VERSION,
  corePingParamsSchema,
  corePingResultSchema,
  defineCoreOperation,
  problemDetailsSchema,
  type CoreOperationOutcome,
} from '@wewant-memory/shared';
import { createTempDir } from './support/fixtures';
import {
  extractAcesFromSddl,
  getCanonicalCurrentUserAces,
  getCurrentUserSid,
  getFileSddl,
  getNamedPipeSddl,
} from './support/windows-acl';

const tempDirs: string[] = [];
const boundaries: IpcBoundary[] = [];

function makeTempDir(): string {
  const dir = createTempDir('wewant-memory-ipc-runtime-boundary-');
  tempDirs.push(dir);
  return dir;
}

const probeOperation = defineCoreOperation({
  name: 'test.probe',
  kind: 'read',
  capabilities: ['test.probe'],
  input: corePingParamsSchema,
  output: corePingResultSchema,
});

function probeRegistration() {
  return createOperationRegistration(probeOperation, () => ({
    ok: true,
    result: {
      pid: 4_242,
      protocolVersion: CORE_PROTOCOL_VERSION,
      appVersion: APP_VERSION,
      schemaVersion: '001_initial',
      operations: ['test.probe'],
    },
  }));
}

async function startBoundary(runtimeDir: string): Promise<IpcBoundary> {
  const boundary = await startIpcBoundary({
    runtimeDir,
    security: createRuntimeSecurity(),
    operations: [probeRegistration()],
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

describe('ipc 运行时边界（真实命名管道 × 真实 Windows ACL）', () => {
  it(
    '描述文件、安装令牌与命名管道 ACL 仅当前用户，注入操作可经真实管道调用',
    { timeout: 30_000 },
    async () => {
      const runtimeDir = makeTempDir();
      const boundary = await startBoundary(runtimeDir);
      const descriptor = await readRuntimeDescriptor(runtimeDir);

      expect(descriptor).toEqual({
        pipeName: boundary.pipeName,
        pid: process.pid,
        token: boundary.token,
        protocolVersion: descriptor.protocolVersion,
      });
      expect(existsSync(join(runtimeDir, RUNTIME_DESCRIPTOR_FILE_NAME))).toBe(true);
      expect(existsSync(join(runtimeDir, INSTALL_TOKEN_FILE_NAME))).toBe(true);

      if (process.platform === 'win32') {
        const expectedAces = getCanonicalCurrentUserAces(getCurrentUserSid());
        expect(
          extractAcesFromSddl(getFileSddl(join(runtimeDir, RUNTIME_DESCRIPTOR_FILE_NAME))),
        ).toBe(expectedAces);
        expect(extractAcesFromSddl(getFileSddl(join(runtimeDir, INSTALL_TOKEN_FILE_NAME)))).toBe(
          expectedAces,
        );
        expect(extractAcesFromSddl(getNamedPipeSddl(descriptor.pipeName))).toBe(expectedAces);
      }

      const client = createIpcClient({
        pipeName: descriptor.pipeName,
        token: descriptor.token,
      });
      await expect(client.invoke(probeOperation, {})).resolves.toEqual({
        ok: true,
        result: {
          pid: 4_242,
          protocolVersion: CORE_PROTOCOL_VERSION,
          appVersion: APP_VERSION,
          schemaVersion: '001_initial',
          operations: ['test.probe'],
        },
      });

      await boundary.close();
      expect(existsSync(join(runtimeDir, RUNTIME_DESCRIPTOR_FILE_NAME))).toBe(false);
    },
  );

  it(
    '真实管道拒绝缺失令牌、错误令牌与协议版本不匹配，之后仍可正常调用',
    { timeout: 30_000 },
    async () => {
      const runtimeDir = makeTempDir();
      const boundary = await startBoundary(runtimeDir);
      const descriptor = await readRuntimeDescriptor(runtimeDir);
      const endpoint = { pipeName: descriptor.pipeName, token: descriptor.token };

      expectProblemOutcome(
        await createIpcClient({ ...endpoint, token: '' }).invoke(probeOperation, {}),
        { status: 401, code: IPC_ERROR_CODES.tokenMissing },
      );
      expectProblemOutcome(
        await createIpcClient({ ...endpoint, token: 'wrong-token' }).invoke(probeOperation, {}),
        { status: 401, code: IPC_ERROR_CODES.tokenInvalid },
      );
      expectProblemOutcome(
        await createIpcClient({ ...endpoint, protocolVersion: '999' }).invoke(probeOperation, {}),
        {
          status: 400,
          code: IPC_ERROR_CODES.protocolVersionMismatch,
          context: { expected: descriptor.protocolVersion, received: '999' },
        },
      );

      await expect(createIpcClient(endpoint).invoke(probeOperation, {})).resolves.toMatchObject({
        ok: true,
      });

      await boundary.close();
    },
  );
});
