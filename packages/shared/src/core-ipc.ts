import { z } from 'zod';
import { problemDetailsSchema, type ProblemDetails } from './problem-details';

export const CORE_PROTOCOL_VERSION = '1';
export const CORE_IPC_DEFAULT_TIMEOUT_MS = 3000;
export const CORE_IPC_MAX_MESSAGE_BYTES = 64 * 1024;

export const CORE_IPC_ERROR_CODES = {
  invalidRequest: 'ipc.invalid_request',
  tokenMissing: 'ipc.token_missing',
  tokenInvalid: 'ipc.token_invalid',
  protocolVersionMismatch: 'ipc.protocol_version_mismatch',
  methodNotFound: 'ipc.method_not_found',
  invalidResponse: 'ipc.invalid_response',
  coreNotRunning: 'core.not_running',
  coreTimeout: 'core.timeout',
} as const;

export const coreIpcMethodSchema = z.enum(['ping']);
export type CoreIpcMethod = z.infer<typeof coreIpcMethodSchema>;

export const coreIpcRequestSchema = z
  .object({
    protocolVersion: z.string().min(1),
    method: coreIpcMethodSchema,
    token: z.string().min(1),
  })
  .strict();
export type CoreIpcRequest = z.infer<typeof coreIpcRequestSchema>;

export const coreIpcPingResultSchema = z
  .object({
    pid: z.number().int().positive(),
    protocolVersion: z.string().min(1),
    schemaVersion: z.string().min(1),
  })
  .strict();
export type CoreIpcPingResult = z.infer<typeof coreIpcPingResultSchema>;

export const coreIpcSuccessResponseSchema = z
  .object({
    ok: z.literal(true),
    result: z.json(),
  })
  .strict();

export const coreIpcErrorResponseSchema = z
  .object({
    ok: z.literal(false),
    error: problemDetailsSchema,
  })
  .strict();

export const coreIpcResponseSchema = z.discriminatedUnion('ok', [
  coreIpcSuccessResponseSchema,
  coreIpcErrorResponseSchema,
]);
export type CoreIpcSuccessResponse = z.infer<typeof coreIpcSuccessResponseSchema>;
export type CoreIpcErrorResponse = z.infer<typeof coreIpcErrorResponseSchema>;
export type CoreIpcResponse = z.infer<typeof coreIpcResponseSchema>;

export interface CoreIpcConnectionOptions {
  pipeName: string;
  token: string;
  protocolVersion: string;
  timeoutMs?: number;
}

export type CoreIpcOutcome<T> = { ok: true; result: T } | { ok: false; error: ProblemDetails };
