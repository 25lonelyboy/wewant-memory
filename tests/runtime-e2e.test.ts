import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { _electron as electron, type ElectronApplication } from 'playwright';
import { afterEach, describe, expect, it } from 'vitest';
import {
  RUNTIME_DESCRIPTOR_FILE_NAME,
  problemDetailsSchema,
  runtimeDescriptorSchema,
  type ProblemDetails,
  type RuntimeDescriptor,
} from '@wewant-memory/shared';
import { createTempDir } from './support/fixtures';
import { startShimClient, type ShimClient } from './support/shim-client';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const appDir = join(repoRoot, 'packages', 'app');
const appRequire = createRequire(join(appDir, 'package.json'));
const electronExecutablePath = appRequire('electron') as string;

const tempDirs: string[] = [];
const launchedApps: ElectronApplication[] = [];
const shimClients: ShimClient[] = [];

function makeTempDir(): string {
  const dir = createTempDir('wewant-memory-runtime-e2e-');
  tempDirs.push(dir);
  return dir;
}

function inheritedEnv(overrides: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      env[key] = value;
    }
  }
  return { ...env, ...overrides };
}

function descriptorPath(runtimeDir: string): string {
  return join(runtimeDir, RUNTIME_DESCRIPTOR_FILE_NAME);
}

function readDescriptor(runtimeDir: string): RuntimeDescriptor {
  return runtimeDescriptorSchema.parse(
    JSON.parse(readFileSync(descriptorPath(runtimeDir), 'utf8')),
  );
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error) {
      return (error as { code?: unknown }).code === 'EPERM';
    }
    return false;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor<T>(
  check: () => Promise<T> | T,
  predicate: (value: T) => boolean,
  description: string,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastValue: T | undefined;
  while (Date.now() < deadline) {
    try {
      lastValue = await check();
      if (predicate(lastValue)) {
        return lastValue;
      }
    } catch {
      // 轮询期间对象可能尚未就绪
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}; last value: ${JSON.stringify(lastValue)}`);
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

async function launchApp(runtimeDir: string): Promise<ElectronApplication> {
  const app = await electron.launch({
    executablePath: electronExecutablePath,
    args: [appDir],
    env: inheritedEnv({ WEWANT_MEMORY_RUNTIME_DIR: runtimeDir }),
    timeout: 30_000,
  });
  launchedApps.push(app);
  const window = await app.firstWindow({ timeout: 30_000 });
  await window.locator('[data-core-state="ready"]').waitFor({ timeout: 30_000 });
  return app;
}

async function startShim(runtimeDir: string): Promise<ShimClient> {
  const shim = await startShimClient(runtimeDir);
  shimClients.push(shim);
  return shim;
}

async function waitForAppExit(
  app: ElectronApplication,
  timeoutMs = 20_000,
): Promise<number | null> {
  const child = app.process();
  if (child.exitCode !== null) {
    return child.exitCode;
  }
  return new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Timed out waiting for explicit quit to exit the app'));
    }, timeoutMs);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

afterEach(async () => {
  for (const shim of shimClients.splice(0)) {
    try {
      await shim.close();
    } catch {
      // 测试失败后的兜底清理
    }
  }
  for (const app of launchedApps.splice(0)) {
    try {
      await app.close();
    } catch {
      // 应用可能在测试中已显式退出
    }
  }
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch {
      // Windows 刚释放句柄时可能短暂占用，清理失败不影响断言
    }
  }
});

describe('运行时端到端（真实 Electron 应用 × 真实 MCP shim × 真实 core）', () => {
  it(
    '应用运行时 ping 成功，关闭窗口进托盘后仍成功，显式退出后快速报应用未运行且删除 runtime 描述',
    { timeout: 90_000 },
    async () => {
      const runtimeDir = makeTempDir();
      const app = await launchApp(runtimeDir);
      const descriptor = readDescriptor(runtimeDir);
      const shim = await startShim(runtimeDir);

      const { tools } = await shim.client.listTools();
      expect(tools.map((tool) => tool.name)).toContain('ping');

      const running = await shim.callPing();
      expect(running.isError).toBeFalsy();
      const runningResult = parseToolText(running);
      expect(runningResult).toEqual({
        pid: descriptor.pid,
        protocolVersion: descriptor.protocolVersion,
        schemaVersion: '001_initial',
      });

      await app.evaluate(({ BrowserWindow }) => {
        const browserWindow = BrowserWindow.getAllWindows()[0];
        if (browserWindow === undefined) {
          throw new Error('expected main window');
        }
        browserWindow.close();
      });
      await waitFor(
        () =>
          app.evaluate(({ BrowserWindow }) => {
            const browserWindow = BrowserWindow.getAllWindows()[0];
            if (browserWindow === undefined) {
              return null;
            }
            return {
              visible: browserWindow.isVisible(),
              destroyed: browserWindow.isDestroyed(),
            };
          }),
        (state) => state !== null && !state.visible && !state.destroyed,
        'window to hide to tray',
      );

      expect(app.process().exitCode).toBeNull();
      expect(existsSync(descriptorPath(runtimeDir))).toBe(true);
      expect(readDescriptor(runtimeDir)).toEqual(descriptor);
      expect(isProcessAlive(descriptor.pid)).toBe(true);

      const inTray = await shim.callPing();
      expect(inTray.isError).toBeFalsy();
      expect(parseToolText(inTray)).toEqual(runningResult);

      const processExit = waitForAppExit(app);
      await app.evaluate(({ app: electronApp }) => {
        // 首次 quit 被 before-quit 拦截用于异步停 core；停完后的退出由 main 再次发起
        electronApp.quit();
        electronApp.quit();
      });
      expect(await processExit).toBe(0);

      await waitFor(
        () => existsSync(descriptorPath(runtimeDir)),
        (exists) => !exists,
        'runtime descriptor to be removed',
      );
      await waitFor(
        () => isProcessAlive(descriptor.pid),
        (alive) => !alive,
        'core utility process to stop',
      );

      const startedAt = Date.now();
      const stopped = await shim.callPing();
      const elapsedMs = Date.now() - startedAt;

      expect(stopped.isError).toBe(true);
      expect(readProblem(stopped)).toMatchObject({
        status: 503,
        code: 'core.not_running',
        context: { reason: 'runtime_descriptor_missing' },
      });
      expect(elapsedMs).toBeLessThan(5_000);
    },
  );
});
