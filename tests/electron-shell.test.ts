import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import { afterEach, describe, expect, it } from 'vitest';
import {
  RUNTIME_DESCRIPTOR_FILE_NAME,
  runtimeDescriptorSchema,
  type RuntimeDescriptor,
} from '@wewant-memory/shared';
import { createTempDir } from './support/fixtures';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const appDir = join(repoRoot, 'packages', 'app');
const appRequire = createRequire(join(appDir, 'package.json'));
const electronExecutablePath = appRequire('electron') as string;

const tempDirs: string[] = [];
const launchedApps: ElectronApplication[] = [];
const spawnedProcesses: ChildProcess[] = [];

function makeTempDir(): string {
  const dir = createTempDir('wewant-memory-electron-shell-');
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

function mainProcessPid(app: ElectronApplication): number {
  const pid = app.process().pid;
  if (pid === undefined) {
    throw new Error('Electron main process pid is not available');
  }
  return pid;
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

async function launchApp(runtimeDir: string): Promise<{ app: ElectronApplication; window: Page }> {
  const app = await electron.launch({
    executablePath: electronExecutablePath,
    args: [appDir],
    env: inheritedEnv({ WEWANT_MEMORY_RUNTIME_DIR: runtimeDir }),
    timeout: 30_000,
  });
  launchedApps.push(app);
  const window = await app.firstWindow({ timeout: 30_000 });
  await window.locator('[data-core-state="ready"]').waitFor({ timeout: 30_000 });
  return { app, window };
}

function spawnSecondInstance(runtimeDir: string): ChildProcess {
  const child = spawn(electronExecutablePath, [appDir], {
    env: inheritedEnv({ WEWANT_MEMORY_RUNTIME_DIR: runtimeDir }),
    stdio: 'ignore',
    windowsHide: true,
  });
  spawnedProcesses.push(child);
  return child;
}

async function waitForExit(child: ChildProcess, timeoutMs = 15_000): Promise<number | null> {
  if (child.exitCode !== null) {
    return child.exitCode;
  }
  return new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Timed out waiting for second Electron instance to exit'));
    }, timeoutMs);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

function readBridgeStatus(window: Page): Promise<unknown> {
  return window.evaluate(async () => {
    const bridge = (
      globalThis as unknown as {
        wewantMemory?: { getCoreStatus?: () => Promise<unknown> };
      }
    ).wewantMemory;
    return bridge?.getCoreStatus?.();
  });
}

interface BridgeCoreStatus {
  state: string;
  pid?: number;
  protocolVersion?: string;
  schemaVersion?: string;
}

async function readCoreStatus(window: Page): Promise<BridgeCoreStatus> {
  const status = await readBridgeStatus(window);
  if (typeof status !== 'object' || status === null) {
    throw new Error(`Expected core status object, received ${JSON.stringify(status)}`);
  }
  return status as BridgeCoreStatus;
}

afterEach(async () => {
  for (const app of launchedApps.splice(0)) {
    try {
      await app.close();
    } catch {
      // 应用可能在测试中已显式退出
    }
  }
  for (const child of spawnedProcesses.splice(0)) {
    if (child.exitCode === null && !child.killed) {
      try {
        child.kill();
      } catch {
        // 进程可能已退出
      }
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

describe('Electron 壳（真实应用 + Playwright seam）', () => {
  it(
    '窗口通过类型化 preload IPC 显示 core 已就绪，core 运行在独立 utility process，renderer 无 Node 直接访问',
    { timeout: 90_000 },
    async () => {
      const runtimeDir = makeTempDir();
      const { app, window } = await launchApp(runtimeDir);

      const statusElement = window.locator('#core-status');
      expect(await statusElement.textContent()).toContain('core 已就绪');
      expect(await statusElement.getAttribute('data-core-state')).toBe('ready');

      const status = await readCoreStatus(window);
      expect(status.state).toBe('ready');
      expect(typeof status.pid).toBe('number');
      expect(typeof status.protocolVersion).toBe('string');
      expect(status.schemaVersion).toBe('001_initial');
      if (
        status.state !== 'ready' ||
        typeof status.pid !== 'number' ||
        typeof status.protocolVersion !== 'string'
      ) {
        throw new Error('expected ready core status');
      }

      const descriptor = readDescriptor(runtimeDir);
      expect(status.pid).toBe(descriptor.pid);
      expect(status.protocolVersion).toBe(descriptor.protocolVersion);
      expect(status.schemaVersion).toBe('001_initial');

      const mainPid = mainProcessPid(app);
      expect(status.pid).not.toBe(mainPid);
      expect(isProcessAlive(status.pid)).toBe(true);

      const webPreferences = await app.evaluate(({ BrowserWindow }) => {
        const browserWindow = BrowserWindow.getAllWindows()[0];
        if (browserWindow === undefined) {
          return null;
        }
        const webContents = browserWindow.webContents as unknown as {
          getLastWebPreferences?: () => {
            contextIsolation: boolean;
            nodeIntegration: boolean;
            sandbox: boolean;
          };
        };
        if (typeof webContents.getLastWebPreferences !== 'function') {
          return null;
        }
        const preferences = webContents.getLastWebPreferences();
        return {
          contextIsolation: preferences.contextIsolation,
          nodeIntegration: preferences.nodeIntegration,
          sandbox: preferences.sandbox,
        };
      });
      expect(webPreferences).toEqual({
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      });

      const exposure = await window.evaluate(() => {
        const globals = globalThis as Record<string, unknown>;
        const bridge = globals['wewantMemory'];
        return {
          require: typeof globals['require'],
          process: typeof globals['process'],
          module: typeof globals['module'],
          buffer: typeof globals['Buffer'],
          electron: typeof globals['electron'],
          bridgeKeys: Object.keys((bridge as object | undefined) ?? {}),
        };
      });
      expect(exposure).toEqual({
        require: 'undefined',
        process: 'undefined',
        module: 'undefined',
        buffer: 'undefined',
        electron: 'undefined',
        bridgeKeys: ['getCoreStatus'],
      });

      const nodeImportBlocked = await window.evaluate(async () => {
        try {
          await import('node:fs');
          return false;
        } catch {
          return true;
        }
      });
      expect(nodeImportBlocked).toBe(true);
    },
  );

  it(
    '单实例锁生效：重复启动立即退出，不产生第二个应用或第二个 core',
    { timeout: 90_000 },
    async () => {
      const runtimeDir = makeTempDir();
      const { app, window } = await launchApp(runtimeDir);
      const descriptorBefore = readDescriptor(runtimeDir);
      const mainPid = mainProcessPid(app);

      const second = spawnSecondInstance(runtimeDir);
      const exitCode = await waitForExit(second);
      expect(exitCode).toBe(0);

      expect(app.process().exitCode).toBeNull();
      expect(isProcessAlive(mainPid)).toBe(true);
      expect(isProcessAlive(descriptorBefore.pid)).toBe(true);
      expect(readDescriptor(runtimeDir)).toEqual(descriptorBefore);
      expect(await readCoreStatus(window)).toMatchObject({
        state: 'ready',
        pid: descriptorBefore.pid,
      });
    },
  );

  it('关闭窗口进入托盘后 core 继续存活，重复启动可重新显示窗口', { timeout: 90_000 }, async () => {
    const runtimeDir = makeTempDir();
    const { app, window } = await launchApp(runtimeDir);
    const descriptorBefore = readDescriptor(runtimeDir);

    await app.evaluate(({ BrowserWindow }) => {
      const browserWindow = BrowserWindow.getAllWindows()[0];
      if (browserWindow === undefined) {
        throw new Error('expected main window');
      }
      browserWindow.close();
    });

    const windowHiddenState = await waitFor(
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
    expect(windowHiddenState).toEqual({ visible: false, destroyed: false });

    expect(app.process().exitCode).toBeNull();
    expect(existsSync(descriptorPath(runtimeDir))).toBe(true);
    expect(readDescriptor(runtimeDir)).toEqual(descriptorBefore);
    expect(isProcessAlive(descriptorBefore.pid)).toBe(true);
    expect(await readCoreStatus(window)).toMatchObject({
      state: 'ready',
      pid: descriptorBefore.pid,
    });

    const second = spawnSecondInstance(runtimeDir);
    expect(await waitForExit(second)).toBe(0);

    await waitFor(
      () =>
        app.evaluate(({ BrowserWindow }) => {
          const browserWindow = BrowserWindow.getAllWindows()[0];
          return browserWindow?.isVisible() ?? false;
        }),
      (visible) => visible,
      'second instance to show the existing window',
    );
    expect(await readCoreStatus(window)).toMatchObject({
      state: 'ready',
      pid: descriptorBefore.pid,
    });
  });

  it('显式退出停止 core 并删除 runtime 描述', { timeout: 90_000 }, async () => {
    const runtimeDir = makeTempDir();
    const { app } = await launchApp(runtimeDir);
    const descriptor = readDescriptor(runtimeDir);
    const mainPid = mainProcessPid(app);

    const processExit = new Promise<number | null>((resolve) => {
      const child = app.process();
      if (child.exitCode !== null) {
        resolve(child.exitCode);
        return;
      }
      child.once('exit', (code) => {
        resolve(code);
      });
    });
    await app.evaluate(({ app: electronApp }) => {
      electronApp.quit();
      electronApp.quit();
    });
    const exitCode = await Promise.race([
      processExit,
      delay(20_000).then(() => {
        throw new Error('Timed out waiting for explicit quit to exit the app');
      }),
    ]);
    expect(exitCode).toBe(0);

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
    await waitFor(
      () => isProcessAlive(mainPid),
      (alive) => !alive,
      'electron main process to exit',
    );
  });
});
