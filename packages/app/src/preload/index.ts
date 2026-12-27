import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  coreEventEnvelopeSchema,
  type CoreEventEnvelope,
  type JsonValue,
} from '@wewant-memory/shared';
import {
  APP_BRIDGE_GLOBAL_KEY,
  APP_IPC_CHANNELS,
  appInvokeResponseSchema,
  coreStatusSchema,
  type AppInvokeRequest,
  type AppInvokeResponse,
  type CoreStatus,
  type WewantMemoryBridge,
} from '@wewant-memory/shared/app-ipc';

const bridge: WewantMemoryBridge = {
  getCoreStatus: async (): Promise<CoreStatus> => {
    const result: unknown = await ipcRenderer.invoke(APP_IPC_CHANNELS.coreStatus);
    return coreStatusSchema.parse(result);
  },
  invoke: async (operation: string, params: JsonValue): Promise<AppInvokeResponse> => {
    const request: AppInvokeRequest = { operation, params };
    const result: unknown = await ipcRenderer.invoke(APP_IPC_CHANNELS.invoke, request);
    return appInvokeResponseSchema.parse(result);
  },
  onEvent: (listener: (event: CoreEventEnvelope) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, payload: unknown): void => {
      const parsed = coreEventEnvelopeSchema.safeParse(payload);
      if (!parsed.success) {
        return;
      }
      listener(parsed.data);
    };
    ipcRenderer.on(APP_IPC_CHANNELS.event, handler);
    return () => {
      ipcRenderer.removeListener(APP_IPC_CHANNELS.event, handler);
    };
  },
};

contextBridge.exposeInMainWorld(APP_BRIDGE_GLOBAL_KEY, bridge);
