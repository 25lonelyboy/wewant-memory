import { z } from 'zod';
import { coreIpcPingResultSchema } from './core-ipc';
import { problemDetailsSchema } from './problem-details';

export const APP_IPC_CHANNELS = {
  coreStatus: 'core:status',
} as const;

export const APP_BRIDGE_GLOBAL_KEY = 'wewantMemory' as const;

export const coreStatusSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('starting') }).strict(),
  coreIpcPingResultSchema.extend({ state: z.literal('ready') }).strict(),
  z
    .object({
      state: z.literal('failed'),
      error: problemDetailsSchema,
    })
    .strict(),
]);
export type CoreStatus = z.infer<typeof coreStatusSchema>;

export interface WewantMemoryBridge {
  getCoreStatus(): Promise<CoreStatus>;
}

export const coreProcessToMainMessageSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('ready'),
      status: coreIpcPingResultSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('failed'),
      error: problemDetailsSchema,
    })
    .strict(),
  z.object({ type: z.literal('stopped') }).strict(),
]);
export type CoreProcessToMainMessage = z.infer<typeof coreProcessToMainMessageSchema>;

export const mainToCoreProcessMessageSchema = z
  .object({
    type: z.literal('stop'),
  })
  .strict();
export type MainToCoreProcessMessage = z.infer<typeof mainToCoreProcessMessageSchema>;
