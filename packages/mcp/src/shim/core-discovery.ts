import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CORE_IPC_ERROR_CODES,
  CORE_PROTOCOL_VERSION,
  RUNTIME_DESCRIPTOR_FILE_NAME,
  createProblemDetails,
  runtimeDescriptorSchema,
  type CoreIpcOutcome,
  type CoreIpcPingResult,
  type ProblemDetails,
  type RuntimeDescriptor,
} from '@wewant-memory/shared';
import { pingCore } from './core-ipc-client';
import { errorCodeOf, hasErrorCode } from './error-code';

export interface PingRunningCoreOptions {
  runtimeDir: string;
  timeoutMs?: number;
}

function invalidDescriptorProblem(detail: string): ProblemDetails {
  return createProblemDetails({
    status: 502,
    code: CORE_IPC_ERROR_CODES.invalidResponse,
    title: 'Invalid core runtime descriptor',
    detail,
    context: { reason: 'runtime_descriptor_invalid' },
  });
}

async function readRuntimeDescriptor(
  runtimeDir: string,
): Promise<CoreIpcOutcome<RuntimeDescriptor>> {
  const path = join(runtimeDir, RUNTIME_DESCRIPTOR_FILE_NAME);
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) {
      return {
        ok: false,
        error: createProblemDetails({
          status: 503,
          code: CORE_IPC_ERROR_CODES.coreNotRunning,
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
        code: CORE_IPC_ERROR_CODES.coreNotRunning,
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

export async function pingRunningCore(
  options: PingRunningCoreOptions,
): Promise<CoreIpcOutcome<CoreIpcPingResult>> {
  const descriptorOutcome = await readRuntimeDescriptor(options.runtimeDir);
  if (!descriptorOutcome.ok) {
    return descriptorOutcome;
  }
  const descriptor = descriptorOutcome.result;
  return pingCore({
    pipeName: descriptor.pipeName,
    token: descriptor.token,
    protocolVersion: CORE_PROTOCOL_VERSION,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });
}
