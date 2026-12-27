import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { createPipeName } from '@wewant-memory/ipc';
import { APP_VERSION, CORE_PROTOCOL_VERSION } from '@wewant-memory/shared';
import { startCoreHost, type CoreHost } from './support/core-host';
import { startFakeCoreIpcServer, type FakeCoreIpcServer } from './support/fake-core-ipc';
import { createTempDir } from './support/fixtures';
import { parseToolText, readProblem } from './support/mcp-result';
import { descriptorPath, readDescriptor, writeDescriptor } from './support/runtime';
import { startShimClient, type ShimClient, type ShimEntry } from './support/shim-client';

const tempDirs: string[] = [];
const startedHosts: CoreHost[] = [];
const shimClients: ShimClient[] = [];
const fakeServers: FakeCoreIpcServer[] = [];

function makeTempDir(): string {
  const dir = createTempDir('wewant-memory-mcp-shim-');
  tempDirs.push(dir);
  return dir;
}

async function startHost(dataDir: string): Promise<CoreHost> {
  const host = await startCoreHost({ runtimeDir: dataDir });
  startedHosts.push(host);
  return host;
}

async function startShim(dataDir: string, entry: ShimEntry = 'source'): Promise<ShimClient> {
  const shim = await startShimClient(dataDir, entry);
  shimClients.push(shim);
  return shim;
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

describe('MCP shim（真实 stdio MCP 客户端 seam）', () => {
  it(
    '真实 MCP 客户端经 stdio 列出 ping 并调用返回运行中 core 的状态',
    { timeout: 30_000 },
    async () => {
      const dataDir = makeTempDir();
      const host = await startHost(dataDir);
      const descriptor = readDescriptor(dataDir);
      const shim = await startShim(dataDir);

      const { tools } = await shim.client.listTools();
      expect(tools.map((tool) => tool.name)).toContain('ping');

      const result = await shim.callPing();
      expect(result.isError).toBeFalsy();
      expect(parseToolText(result)).toEqual({
        pid: process.pid,
        protocolVersion: descriptor.protocolVersion,
        appVersion: APP_VERSION,
        schemaVersion: '001_initial',
        operations: ['ping'],
      });

      await host.stop();
    },
  );

  it('构建产物入口 dist/shim/main.mjs 经真实 MCP 客户端可 ping', { timeout: 30_000 }, async () => {
    const dataDir = makeTempDir();
    const host = await startHost(dataDir);
    const descriptor = readDescriptor(dataDir);
    const shim = await startShim(dataDir, 'dist');

    const { tools } = await shim.client.listTools();
    expect(tools.map((tool) => tool.name)).toContain('ping');

    const result = await shim.callPing();
    expect(result.isError).toBeFalsy();
    expect(parseToolText(result)).toEqual({
      pid: process.pid,
      protocolVersion: descriptor.protocolVersion,
      appVersion: APP_VERSION,
      schemaVersion: '001_initial',
      operations: ['ping'],
    });

    await host.stop();
  });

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
        pipeName: createPipeName(),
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
    const host = await startHost(dataDir);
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
    await host.stop();
  });

  it('协议版本不匹配时透传 core 的 ProblemDetails 作为 MCP 错误', { timeout: 30_000 }, async () => {
    const dataDir = makeTempDir();
    const pipeName = createPipeName();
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
    const first = await startHost(dataDir);
    const firstDescriptor = readDescriptor(dataDir);
    const shim = await startShim(dataDir);

    const before = await shim.callPing();
    expect(before.isError).toBeFalsy();
    expect(parseToolText(before)).toMatchObject({ schemaVersion: '001_initial' });

    await first.stop();
    const second = await startHost(dataDir);
    const secondDescriptor = readDescriptor(dataDir);
    expect(secondDescriptor.pipeName).not.toBe(firstDescriptor.pipeName);

    const after = await shim.callPing();
    expect(after.isError).toBeFalsy();
    expect(parseToolText(after)).toEqual({
      pid: process.pid,
      protocolVersion: secondDescriptor.protocolVersion,
      appVersion: APP_VERSION,
      schemaVersion: '001_initial',
      operations: ['ping'],
    });
    await second.stop();
  });
});
