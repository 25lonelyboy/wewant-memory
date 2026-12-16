import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  newUuidV7,
  RUNTIME_DESCRIPTOR_FILE_NAME,
  runtimeDescriptorSchema,
  type RuntimeDescriptor,
} from '@wewant-memory/shared';
import type { RuntimeSecurityPort } from '../ports';

const INSTALL_TOKEN_FILE_NAME = 'install-token';

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

function descriptorPath(runtimeDir: string): string {
  return join(runtimeDir, RUNTIME_DESCRIPTOR_FILE_NAME);
}

async function writeFileRestricted(
  targetPath: string,
  content: string,
  security: RuntimeSecurityPort,
): Promise<void> {
  await mkdir(dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.${String(process.pid)}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(tempPath, '', { flag: 'wx', mode: 0o600 });
    await security.restrictFileToCurrentUser(tempPath);
    await writeFile(tempPath, content, 'utf8');
    await rename(tempPath, targetPath);
  } catch (error) {
    try {
      await rm(tempPath, { force: true });
    } catch {
      // 保留主错误
    }
    throw error;
  }
}

export async function ensureInstallToken(
  runtimeDir: string,
  security: RuntimeSecurityPort,
): Promise<string> {
  await mkdir(runtimeDir, { recursive: true });
  const tokenPath = join(runtimeDir, INSTALL_TOKEN_FILE_NAME);
  let existing: string | undefined;
  try {
    existing = (await readFile(tokenPath, 'utf8')).trim();
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT')) {
      throw error;
    }
  }
  if (existing !== undefined && existing.length > 0) {
    await security.restrictFileToCurrentUser(tokenPath);
    return existing;
  }
  const token = randomBytes(32).toString('base64url');
  await writeFileRestricted(tokenPath, token, security);
  return token;
}

export function createPipeName(): string {
  return `\\\\.\\pipe\\wewant-memory-${newUuidV7()}`;
}

export async function writeRuntimeDescriptor(
  runtimeDir: string,
  descriptor: RuntimeDescriptor,
  security: RuntimeSecurityPort,
): Promise<void> {
  const parsed = runtimeDescriptorSchema.parse(descriptor);
  await writeFileRestricted(descriptorPath(runtimeDir), JSON.stringify(parsed), security);
}

export async function removeRuntimeDescriptor(
  runtimeDir: string,
  expected: Pick<RuntimeDescriptor, 'pid' | 'token'>,
): Promise<void> {
  const targetPath = descriptorPath(runtimeDir);
  let raw: string;
  try {
    raw = await readFile(targetPath, 'utf8');
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) {
      return;
    }
    throw error;
  }
  let parsed: RuntimeDescriptor;
  try {
    parsed = runtimeDescriptorSchema.parse(JSON.parse(raw));
  } catch {
    return;
  }
  if (parsed.pid === expected.pid && parsed.token === expected.token) {
    await rm(targetPath, { force: true });
  }
}
