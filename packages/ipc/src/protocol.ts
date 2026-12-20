import { z } from 'zod';
import { problemDetailsSchema } from '@wewant-memory/shared';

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
