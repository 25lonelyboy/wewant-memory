import type { WewantMemoryBridge } from '@wewant-memory/shared/app-ipc';

declare global {
  interface Window {
    readonly wewantMemory: WewantMemoryBridge;
  }
}

export {};
