import { existsSync, rmSync } from 'node:fs';
import type { ElectronApplication } from 'playwright';
import { afterEach, describe, expect, it } from 'vitest';
import { APP_VERSION } from '@wewant-memory/shared';
import { launchElectronApp } from './support/electron';
import { createTempDir } from './support/fixtures';
import { parseToolText, readProblem } from './support/mcp-result';
import {
  descriptorPath,
  isProcessAlive,
  readDescriptor,
  waitFor,
  waitForChildExit,
} from './support/runtime';
import { startShimClient, type ShimClient } from './support/shim-client';

const tempDirs: string[] = [];
const launchedApps: ElectronApplication[] = [];
const shimClients: ShimClient[] = [];

function makeTempDir(): string {
  const dir = createTempDir('wewant-memory-runtime-e2e-');
  tempDirs.push(dir);
  return dir;
}

async function launchApp(runtimeDir: string): Promise<ElectronApplication> {
  const app = await launchElectronApp(runtimeDir);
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
        appVersion: APP_VERSION,
        schemaVersion: '001_initial',
        operations: ['ping'],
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

      const processExit = waitForChildExit(
        app.process(),
        'Timed out waiting for explicit quit to exit the app',
        20_000,
      );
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
