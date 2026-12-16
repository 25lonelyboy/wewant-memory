import { execFile } from 'node:child_process';
import { join } from 'node:path';
import type { RuntimeSecurityPort } from '@wewant-memory/core';

function runExecutable(executable: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(executable, args, { encoding: 'utf8', windowsHide: true }, (error, stdout, stderr) => {
      if (error !== null) {
        const detail = stderr.trim().length > 0 ? `: ${stderr.trim()}` : '';
        reject(
          new Error(`Command failed: ${executable} ${args.join(' ')}${detail}`, { cause: error }),
        );
        return;
      }
      resolve(stdout);
    });
  });
}

function systemExecutable(name: string): string {
  const systemRoot = process.env['SystemRoot'] ?? process.env['WINDIR'];
  return systemRoot === undefined || systemRoot.length === 0
    ? name
    : join(systemRoot, 'System32', name);
}

let cachedCurrentUserSid: string | null = null;

async function getCurrentUserSid(): Promise<string> {
  if (cachedCurrentUserSid !== null) {
    return cachedCurrentUserSid;
  }
  const output = await runExecutable(systemExecutable('whoami.exe'), [
    '/user',
    '/fo',
    'csv',
    '/nh',
  ]);
  const match = /"(S-1-[0-9-]+)"/.exec(output);
  if (match?.[1] === undefined) {
    throw new Error('Unable to determine current user SID from whoami output');
  }
  cachedCurrentUserSid = match[1];
  return cachedCurrentUserSid;
}

async function restrictFileToCurrentUser(filePath: string): Promise<void> {
  const sid = await getCurrentUserSid();
  await runExecutable(systemExecutable('icacls.exe'), [
    filePath,
    '/inheritance:r',
    '/grant:r',
    `*${sid}:F`,
  ]);
}

const FILE_ALL_ACCESS_SDDL_FLAGS = 'FA';
const DACL_SECURITY_INFORMATION = 0x00000004;
const WRITE_DAC = 0x00040000;
const READ_CONTROL = 0x00020000;
const OPEN_EXISTING = 3;
const INVALID_HANDLE_VALUE = -1n;

type NativeFn<Args extends unknown[], Result> = (...args: Args) => Result;

interface WindowsPipeSecurityApi {
  createFile: NativeFn<[string, number, number, null, number, number, null], bigint>;
  closeHandle: NativeFn<[bigint], boolean>;
  localFree: NativeFn<[bigint], bigint>;
  convertStringSddl: NativeFn<[string, number, [bigint | null], null], boolean>;
  setKernelObjectSecurity: NativeFn<[bigint, number, bigint], boolean>;
  lastError: () => number;
}

let cachedPipeSecurityApi: Promise<WindowsPipeSecurityApi> | null = null;

async function loadWindowsPipeSecurityApi(): Promise<WindowsPipeSecurityApi> {
  cachedPipeSecurityApi ??= (async () => {
    const koffi = (await import('koffi')).default;
    const kernel32 = koffi.load('kernel32.dll');
    const advapi32 = koffi.load('advapi32.dll');
    const createFile = kernel32.func(
      'void * __stdcall CreateFileW(str16 lpFileName, uint32 dwDesiredAccess, uint32 dwShareMode, void *lpSecurityAttributes, uint32 dwCreationDisposition, uint32 dwFlagsAndAttributes, void *hTemplateFile)',
    ) as unknown as WindowsPipeSecurityApi['createFile'];
    const closeHandle = kernel32.func(
      'bool __stdcall CloseHandle(void *hObject)',
    ) as unknown as WindowsPipeSecurityApi['closeHandle'];
    const localFree = kernel32.func(
      'void * __stdcall LocalFree(void *hMem)',
    ) as unknown as WindowsPipeSecurityApi['localFree'];
    const convertStringSddl = advapi32.func(
      'bool __stdcall ConvertStringSecurityDescriptorToSecurityDescriptorW(str16 StringSecurityDescriptor, uint32 StringSDRevision, _Out_ void **SecurityDescriptor, void *SecurityDescriptorSize)',
    ) as unknown as WindowsPipeSecurityApi['convertStringSddl'];
    const setKernelObjectSecurity = advapi32.func(
      'bool __stdcall SetKernelObjectSecurity(void *Handle, uint32 SecurityInformation, void *SecurityDescriptor)',
    ) as unknown as WindowsPipeSecurityApi['setKernelObjectSecurity'];
    return {
      createFile,
      closeHandle,
      localFree,
      convertStringSddl,
      setKernelObjectSecurity,
      lastError: () => koffi.errno(),
    };
  })();
  return cachedPipeSecurityApi;
}

async function restrictNamedPipeToCurrentUser(pipePath: string): Promise<void> {
  const sid = await getCurrentUserSid();
  const api = await loadWindowsPipeSecurityApi();
  const handle = api.createFile(
    pipePath,
    WRITE_DAC | READ_CONTROL,
    0,
    null,
    OPEN_EXISTING,
    0,
    null,
  );
  if (handle === INVALID_HANDLE_VALUE || handle === 0n) {
    throw new Error(
      `Unable to open named pipe for ACL tightening (Win32 error ${String(api.lastError())})`,
    );
  }
  try {
    const sddl = `D:P(A;;${FILE_ALL_ACCESS_SDDL_FLAGS};;;${sid})`;
    const descriptorOut: [bigint | null] = [null];
    if (!api.convertStringSddl(sddl, 1, descriptorOut, null)) {
      throw new Error(
        `Unable to build named pipe security descriptor (Win32 error ${String(api.lastError())})`,
      );
    }
    const securityDescriptor = descriptorOut[0];
    if (securityDescriptor === null) {
      throw new Error('Unable to build named pipe security descriptor');
    }
    try {
      if (!api.setKernelObjectSecurity(handle, DACL_SECURITY_INFORMATION, securityDescriptor)) {
        throw new Error(
          `Unable to restrict named pipe DACL (Win32 error ${String(api.lastError())})`,
        );
      }
    } finally {
      api.localFree(securityDescriptor);
    }
  } finally {
    api.closeHandle(handle);
  }
}

export function createRuntimeSecurity(): RuntimeSecurityPort {
  if (process.platform !== 'win32') {
    throw new Error(`Runtime security is only implemented on Windows (${process.platform})`);
  }
  return {
    restrictFileToCurrentUser,
    restrictNamedPipeToCurrentUser,
  };
}
