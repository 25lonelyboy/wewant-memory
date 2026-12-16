import type { CoreStatus } from '@wewant-memory/shared/app-ipc';

function requireStatusElement(): HTMLElement {
  const element = document.getElementById('core-status');
  if (element === null) {
    throw new Error('Missing #core-status element');
  }
  return element;
}

const statusElement = requireStatusElement();

function renderStatus(status: CoreStatus): void {
  statusElement.dataset['coreState'] = status.state;
  switch (status.state) {
    case 'starting':
      statusElement.textContent = '正在启动 core…';
      break;
    case 'ready':
      statusElement.textContent = `core 已就绪（schema ${status.schemaVersion}）`;
      break;
    case 'failed':
      statusElement.textContent = `core 启动失败：${status.error.title}`;
      break;
  }
}

async function refreshStatus(): Promise<void> {
  try {
    renderStatus(await window.wewantMemory.getCoreStatus());
  } catch {
    statusElement.dataset['coreState'] = 'failed';
    statusElement.textContent = 'core 状态不可用';
  }
}

void refreshStatus();
