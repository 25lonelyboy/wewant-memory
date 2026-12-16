import { contextBridge, ipcRenderer } from 'electron';
import {
  APP_BRIDGE_GLOBAL_KEY,
  APP_IPC_CHANNELS,
  coreStatusSchema,
  type CoreStatus,
  type WewantMemoryBridge,
} from '@wewant-memory/shared/app-ipc';

const bridge: WewantMemoryBridge = {
  getCoreStatus: async (): Promise<CoreStatus> => {
    const result: unknown = await ipcRenderer.invoke(APP_IPC_CHANNELS.coreStatus);
    return coreStatusSchema.parse(result);
  },
};

contextBridge.exposeInMainWorld(APP_BRIDGE_GLOBAL_KEY, bridge);
