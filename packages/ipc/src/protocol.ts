import { z } from 'zod';
import { coreEventEnvelopeSchema, problemDetailsSchema } from '@wewant-memory/shared';

export const CORE_IPC_EVENTS_SUBSCRIBE_METHOD = 'events.subscribe' as const;

export const ipcRequestFrameSchema = z
  .object({
    protocolVersion: z.string().min(1),
    token: z.string().min(1),
    method: z.string().min(1),
    requestId: z.string().min(1),
    params: z.json(),
  })
  .strict();
export type IpcRequestFrame = z.infer<typeof ipcRequestFrameSchema>;

export const ipcSuccessResponseSchema = z
  .object({
    ok: z.literal(true),
    result: z.json(),
  })
  .strict();
export type IpcSuccessResponse = z.infer<typeof ipcSuccessResponseSchema>;

export const ipcErrorResponseSchema = z
  .object({
    ok: z.literal(false),
    error: problemDetailsSchema,
  })
  .strict();
export type IpcErrorResponse = z.infer<typeof ipcErrorResponseSchema>;

export const ipcResponseSchema = z.discriminatedUnion('ok', [
  ipcSuccessResponseSchema,
  ipcErrorResponseSchema,
]);
export type IpcResponse = z.infer<typeof ipcResponseSchema>;

export const ipcEventSubscribeParamsSchema = z
  .object({
    topics: z.array(z.string().min(1)).min(1).optional(),
  })
  .strict();
export type IpcEventSubscribeParams = z.infer<typeof ipcEventSubscribeParamsSchema>;

export const ipcEventSubscribeResultSchema = z
  .object({
    subscribed: z.literal(true),
  })
  .strict();
export type IpcEventSubscribeResult = z.infer<typeof ipcEventSubscribeResultSchema>;

export const ipcEventFrameSchema = coreEventEnvelopeSchema
  .extend({
    type: z.literal('event'),
  })
  .strict();
export type IpcEventFrame = z.infer<typeof ipcEventFrameSchema>;
