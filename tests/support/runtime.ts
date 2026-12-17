import type { ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  RUNTIME_DESCRIPTOR_FILE_NAME,
  runtimeDescriptorSchema,
  type RuntimeDescriptor,
} from '@wewant-memory/shared';

export function inheritedEnv(overrides: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      env[key] = value;
    }
  }
  return { ...env, ...overrides };
}

export function descriptorPath(runtimeDir: string): string {
  return join(runtimeDir, RUNTIME_DESCRIPTOR_FILE_NAME);
}

export function readDescriptor(runtimeDir: string): RuntimeDescriptor {
  return runtimeDescriptorSchema.parse(
    JSON.parse(readFileSync(descriptorPath(runtimeDir), 'utf8')),
  );
}

export function writeDescriptor(runtimeDir: string, descriptor: RuntimeDescriptor): void {
  writeFileSync(descriptorPath(runtimeDir), JSON.stringify(descriptor), 'utf8');
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error) {
      return (error as { code?: unknown }).code === 'EPERM';
    }
    return false;
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor<T>(
  check: () => Promise<T> | T,
  predicate: (value: T) => boolean,
  description: string,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastValue: T | undefined;
  while (Date.now() < deadline) {
    try {
      lastValue = await check();
      if (predicate(lastValue)) {
        return lastValue;
      }
    } catch {
      // 轮询期间对象可能尚未就绪
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}; last value: ${JSON.stringify(lastValue)}`);
}

export async function waitForChildExit(
  child: ChildProcess,
  description: string,
  timeoutMs = 20_000,
): Promise<number | null> {
  if (child.exitCode !== null) {
    return child.exitCode;
  }
  return new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(description));
    }, timeoutMs);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}
