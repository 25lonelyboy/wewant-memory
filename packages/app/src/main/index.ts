import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeImage,
  Tray,
  type MenuItemConstructorOptions,
} from 'electron';
import { APP_IPC_CHANNELS, coreStatusSchema } from '@wewant-memory/shared';
import { resolveRuntimeDir } from '@wewant-memory/ipc';
import { startCoreProcess, type CoreProcessHost } from './core-process-host';

const mainDir = fileURLToPath(new URL('.', import.meta.url));
const mainEntryPath = join(mainDir, 'core-process.js');
const preloadPath = join(mainDir, '../preload/index.cjs');
const rendererHtmlPath = join(mainDir, '../renderer/index.html');
const trayIconPath = join(app.getAppPath(), 'resources', 'tray-icon.png');

const runtimeDir = resolveRuntimeDir(process.env);
const userDataDir = join(runtimeDir, 'electron');
mkdirSync(userDataDir, { recursive: true });
app.setName('wewant-memory');
app.setPath('userData', userDataDir);

let coreHost: CoreProcessHost | null = null;
let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitRequested = false;
let readyToQuit = false;

function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 900,
    height: 640,
    title: 'wewant-memory',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  window.on('close', (event) => {
    if (!quitRequested) {
      event.preventDefault();
      window.hide();
    }
  });

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });

  window.on('closed', () => {
    mainWindow = null;
  });

  void window.loadFile(rendererHtmlPath);
  return window;
}

function showMainWindow(): void {
  if (mainWindow === null || mainWindow.isDestroyed()) {
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function createTray(): Tray {
  const icon = nativeImage.createFromPath(trayIconPath);
  const created = new Tray(icon);
  created.setToolTip('wewant-memory');
  const template: MenuItemConstructorOptions[] = [
    {
      label: '显示主窗口',
      click: () => {
        showMainWindow();
      },
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        app.quit();
      },
    },
  ];
  created.setContextMenu(Menu.buildFromTemplate(template));
  created.on('double-click', () => {
    showMainWindow();
  });
  return created;
}

function registerIpcHandlers(): void {
  ipcMain.handle(APP_IPC_CHANNELS.coreStatus, () =>
    coreStatusSchema.parse(coreHost?.status ?? { state: 'starting' }),
  );
}

function finishQuit(): void {
  tray?.destroy();
  tray = null;
  mainWindow?.destroy();
  mainWindow = null;
  readyToQuit = true;
  app.quit();
}

function shutdown(core: CoreProcessHost): void {
  void (async () => {
    try {
      await core.stop();
    } finally {
      finishQuit();
    }
  })();
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.on('window-all-closed', () => {
    // 托盘应用在窗口全部关闭后保持运行，显式退出由 before-quit 处理
  });

  app.on('before-quit', (event) => {
    if (readyToQuit) {
      return;
    }
    event.preventDefault();
    if (quitRequested) {
      return;
    }
    quitRequested = true;
    if (coreHost === null) {
      finishQuit();
      return;
    }
    shutdown(coreHost);
  });

  app
    .whenReady()
    .then(async () => {
      Menu.setApplicationMenu(null);
      registerIpcHandlers();
      tray = createTray();
      coreHost = startCoreProcess({ entryPath: mainEntryPath, runtimeDir });
      await coreHost.started;
      mainWindow = createMainWindow();
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`wewant-memory app failed to start: ${message}\n`);
      app.exit(1);
    });
}
