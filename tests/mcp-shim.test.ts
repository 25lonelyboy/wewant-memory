import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import { startCore, type CoreLogger, type CoreRuntime } from '@wewant-memory/core';
import {
  CORE_PROTOCOL_VERSION,
  RUNTIME_DESCRIPTOR_FILE_NAME,
  newUuidV7,
  problemDetailsSchema,
  runtimeDescriptorSchema,
  type ProblemDetails,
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
import { startFakeCoreIpcServer, type FakeCoreIpcServer } from './support/fake-core-ipc';
import { startShimClient, type ShimClient } from './support/shim-client';

const tempDirs: string[] = [];
const startedRuntimes: CoreRuntime[] = [];
const shimClients: ShimClient[] = [];
const fakeServers: FakeCoreIpcServer[] = [];

function makeTempDir(): string {
  const dir = createTempDir('wewant-memory-mcp-shim-');
  tempDirs.push(dir);
  return dir;
}

function createSilentLogger(): CoreLogger {
  return {
    info: () => undefined,
    error: () => undefined,
  };
}

function createCoreOptions(dataDir: string) {
  const clock = createManualClock('2026-12-16T08:00:00.000Z');
  return {
    storage: createSqliteStorage({ dataDir, clock }),
    clock,
    git: createGitCliAdapter(),
    model: createFakeModel(),
    embedding: createFakeEmbedding(),
    runtimeDir: dataDir,
    runtimeSecurity: createRuntimeSecurity(),
    logger: createSilentLogger(),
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

async function startShim(dataDir: string): Promise<ShimClient> {
  const shim = await startShimClient(dataDir);
  shimClients.push(shim);
  return shim;
}

function readDescriptor(dataDir: string): RuntimeDescriptor {
  return runtimeDescriptorSchema.parse(JSON.parse(readFileSync(descriptorPath(dataDir), 'utf8')));
}

function writeDescriptor(dataDir: string, descriptor: RuntimeDescriptor): void {
  writeFileSync(descriptorPath(dataDir), JSON.stringify(descriptor), 'utf8');
}

function parseToolText(result: CallToolResult): unknown {
  const textBlocks = result.content.filter((block) => block.type === 'text');
  expect(textBlocks).toHaveLength(1);
  const block = textBlocks[0];
  if (block === undefined) {
    throw new Error('Expected a single text content block');
  }
  return JSON.parse(block.text);
}

function readProblem(result: CallToolResult): ProblemDetails {
  return problemDetailsSchema.parse(parseToolText(result));
}

afterEach(async () => {
  for (const shim of shimClients.splice(0)) {
    try {
      await shim.close();
    } catch {
      // 测试失败后的兜底清理
    }
  }
  for (const server of fakeServers.splice(0)) {
    try {
      await server.close();
    } catch {
      // 测试失败后的兜底清理
    }
  }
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

describe('MCP shim（真实 stdio MCP 客户端 seam）', () => {
  it(
    '真实 MCP 客户端经 stdio 列出 ping 并调用返回运行中 core 的状态',
    { timeout: 30_000 },
    async () => {
      const dataDir = makeTempDir();
      const runtime = await startRuntime(dataDir);
      const descriptor = readDescriptor(dataDir);
      const shim = await startShim(dataDir);

      const { tools } = await shim.client.listTools();
      expect(tools.map((tool) => tool.name)).toContain('ping');

      const result = await shim.callPing();
      expect(result.isError).toBeFalsy();
      expect(parseToolText(result)).toEqual({
        pid: process.pid,
        protocolVersion: descriptor.protocolVersion,
        schemaVersion: '001_initial',
      });

      await runtime.stop();
    },
  );

  it(
    '无 runtime 描述时 ping 在有界时间内返回 core 未运行的 MCP 错误',
    { timeout: 30_000 },
    async () => {
      const dataDir = makeTempDir();
      const shim = await startShim(dataDir);

      const startedAt = Date.now();
      const result = await shim.callPing();
      const elapsedMs = Date.now() - startedAt;

      expect(result.isError).toBe(true);
      const problem = readProblem(result);
      expect(problem).toMatchObject({
        status: 503,
        code: 'core.not_running',
        context: { reason: 'runtime_descriptor_missing' },
      });
      expect(problem.title.length).toBeGreaterThan(0);
      expect(elapsedMs).toBeLessThan(5_000);
    },
  );

  it(
    'runtime 描述指向不存在的管道时 ping 在有界时间内返回明确的 MCP 错误',
    { timeout: 30_000 },
    async () => {
      const dataDir = makeTempDir();
      writeDescriptor(dataDir, {
        pipeName: `\\\\.\\pipe\\wewant-memory-missing-${newUuidV7()}`,
        pid: 999_999,
        token: 'unused-install-token',
        protocolVersion: CORE_PROTOCOL_VERSION,
      });
      const shim = await startShim(dataDir);

      const startedAt = Date.now();
      const result = await shim.callPing();
      const elapsedMs = Date.now() - startedAt;

      expect(result.isError).toBe(true);
      const problem = readProblem(result);
      expect(problem).toMatchObject({ status: 503, code: 'core.not_running' });
      expect(typeof problem.context['reason']).toBe('string');
      expect(elapsedMs).toBeLessThan(5_000);
    },
  );

  it('损坏的 runtime 描述返回 ipc.invalid_response 的 MCP 错误', { timeout: 30_000 }, async () => {
    const dataDir = makeTempDir();
    const shim = await startShim(dataDir);

    writeFileSync(descriptorPath(dataDir), '{not-json', 'utf8');
    const invalidJson = await shim.callPing();
    expect(invalidJson.isError).toBe(true);
    expect(readProblem(invalidJson)).toMatchObject({
      status: 502,
      code: 'ipc.invalid_response',
      context: { reason: 'runtime_descriptor_invalid' },
    });

    writeFileSync(descriptorPath(dataDir), '{"pipeName":""}', 'utf8');
    const invalidSchema = await shim.callPing();
    expect(invalidSchema.isError).toBe(true);
    expect(readProblem(invalidSchema)).toMatchObject({
      status: 502,
      code: 'ipc.invalid_response',
      context: { reason: 'runtime_descriptor_invalid' },
    });
  });

  it('runtime 描述不可读时返回 core 未运行的 MCP 错误', { timeout: 30_000 }, async () => {
    const dataDir = makeTempDir();
    mkdirSync(descriptorPath(dataDir));
    const shim = await startShim(dataDir);

    const result = await shim.callPing();

    expect(result.isError).toBe(true);
    expect(readProblem(result)).toMatchObject({
      status: 503,
      code: 'core.not_running',
      context: { reason: 'runtime_descriptor_unreadable' },
    });
  });

  it('错误令牌返回带 ProblemDetails 的 MCP 错误', { timeout: 30_000 }, async () => {
    const dataDir = makeTempDir();
    const runtime = await startRuntime(dataDir);
    const descriptor = readDescriptor(dataDir);
    writeDescriptor(dataDir, { ...descriptor, token: 'wrong-install-token' });
    const shim = await startShim(dataDir);

    const result = await shim.callPing();

    expect(result.isError).toBe(true);
    const problem = readProblem(result);
    expect(problem).toMatchObject({
      status: 401,
      code: 'ipc.token_invalid',
    });
    expect(problem.title.length).toBeGreaterThan(0);
    await runtime.stop();
  });

  it('协议版本不匹配时透传 core 的 ProblemDetails 作为 MCP 错误', { timeout: 30_000 }, async () => {
    const dataDir = makeTempDir();
    const pipeName = `\\\\.\\pipe\\wewant-memory-fake-core-${newUuidV7()}`;
    const token = 'install-token';
    const fakeCore = await startFakeCoreIpcServer({
      pipeName,
      token,
      protocolVersion: '999',
    });
    fakeServers.push(fakeCore);
    writeDescriptor(dataDir, {
      pipeName,
      pid: 999_999,
      token,
      protocolVersion: '999',
    });
    const shim = await startShim(dataDir);

    const result = await shim.callPing();

    expect(result.isError).toBe(true);
    expect(readProblem(result)).toMatchObject({
      status: 400,
      code: 'ipc.protocol_version_mismatch',
      context: {
        expected: '999',
        received: CORE_PROTOCOL_VERSION,
      },
    });
  });

  it('core 重启后同一 shim 读取新 runtime 描述并恢复连接', { timeout: 30_000 }, async () => {
    const dataDir = makeTempDir();
    const first = await startRuntime(dataDir);
    const firstDescriptor = readDescriptor(dataDir);
    const shim = await startShim(dataDir);

    const before = await shim.callPing();
    expect(before.isError).toBeFalsy();
    expect(parseToolText(before)).toMatchObject({ schemaVersion: '001_initial' });

    await first.stop();
    const second = await startRuntime(dataDir);
    const secondDescriptor = readDescriptor(dataDir);
    expect(secondDescriptor.pipeName).not.toBe(firstDescriptor.pipeName);

    const after = await shim.callPing();
    expect(after.isError).toBeFalsy();
    expect(parseToolText(after)).toEqual({
      pid: process.pid,
      protocolVersion: secondDescriptor.protocolVersion,
      schemaVersion: '001_initial',
    });
    await second.stop();
  });
});
