import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createProblemDetails, type CoreOperationOutcome } from '@wewant-memory/shared';
import { IPC_ERROR_CODES } from '../errors';
import {
  RUNTIME_DESCRIPTOR_FILE_NAME,
  runtimeDescriptorSchema,
  type RuntimeDescriptor,
} from './runtime-descriptor';

function errorCodeOf(error: unknown, fallback: string): string {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return fallback;
  }
  const code: unknown = error.code;
  return typeof code === 'string' && code.length > 0 ? code : fallback;
}

function invalidDescriptorProblem(detail: string) {
  return createProblemDetails({
    status: 502,
    code: IPC_ERROR_CODES.invalidResponse,
    title: 'Invalid core runtime descriptor',
    detail,
    context: { reason: 'runtime_descriptor_invalid' },
  });
}

export async function discoverRuntimeDescriptor(
  runtimeDir: string,
): Promise<CoreOperationOutcome<RuntimeDescriptor>> {
  const path = join(runtimeDir, RUNTIME_DESCRIPTOR_FILE_NAME);
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    if (errorCodeOf(error, 'unknown') === 'ENOENT') {
      return {
        ok: false,
        error: createProblemDetails({
          status: 503,
          code: IPC_ERROR_CODES.coreNotRunning,
          title: 'Core is not running',
          detail: 'Core runtime descriptor is missing; start the application first',
          context: { reason: 'runtime_descriptor_missing' },
        }),
      };
    }
    const reason = errorCodeOf(error, 'unknown');
    return {
      ok: false,
      error: createProblemDetails({
        status: 503,
        code: IPC_ERROR_CODES.coreNotRunning,
        title: 'Core is not running',
        detail: `Unable to read core runtime descriptor (${reason})`,
        context: { reason: 'runtime_descriptor_unreadable', errorCode: reason },
      }),
    };
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      error: invalidDescriptorProblem('Core runtime descriptor was not valid JSON'),
    };
  }
  const parsed = runtimeDescriptorSchema.safeParse(payload);
  if (!parsed.success) {
    return {
      ok: false,
      error: invalidDescriptorProblem('Core runtime descriptor did not match the expected schema'),
    };
  }
  return { ok: true, result: parsed.data };
}
