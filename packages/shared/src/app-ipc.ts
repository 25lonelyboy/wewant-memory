import { z } from 'zod';
import type { CoreEventEnvelope } from './core-events';
import { corePingResultSchema } from './core-operations';
import { problemDetailsSchema, type JsonValue } from './problem-details';

export const APP_IPC_CHANNELS = {
  coreStatus: 'core:status',
  invoke: 'core:invoke',
  event: 'core:event',
} as const;

export const APP_IPC_ERROR_CODES = {
  invalidRequest: 'app.invalid_request',
  operationNotAllowed: 'app.operation_not_allowed',
  operationUnknown: 'app.operation_unknown',
  coreUnavailable: 'app.core_unavailable',
  internalError: 'app.internal_error',
} as const;

export const APP_BRIDGE_GLOBAL_KEY = 'wewantMemory' as const;

export const appInvokeRequestSchema = z
  .object({
    operation: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0, 'Operation name must not be blank'),
    params: z.json(),
  })
  .strict();
export type AppInvokeRequest = z.infer<typeof appInvokeRequestSchema>;

export const appInvokeSuccessSchema = z
  .object({
    ok: z.literal(true),
    result: z.json(),
  })
  .strict();

export const appInvokeErrorSchema = z
  .object({
    ok: z.literal(false),
    error: problemDetailsSchema,
  })
  .strict();

export const appInvokeResponseSchema = z.discriminatedUnion('ok', [
  appInvokeSuccessSchema,
  appInvokeErrorSchema,
]);
export type AppInvokeResponse = z.infer<typeof appInvokeResponseSchema>;

export const coreStatusSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('starting') }).strict(),
  corePingResultSchema.extend({ state: z.literal('ready') }).strict(),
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
  invoke(operation: string, params: JsonValue): Promise<AppInvokeResponse>;
  onEvent(listener: (event: CoreEventEnvelope) => void): () => void;
}

export const coreProcessToMainMessageSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('ready'),
      status: corePingResultSchema,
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
