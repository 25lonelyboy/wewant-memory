import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function getCurrentUserSid(): string {
  const systemRoot = process.env['SystemRoot'] ?? 'C:\\Windows';
  const whoami = join(systemRoot, 'System32', 'whoami.exe');
  const output = execFileSync(whoami, ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const match = /"(S-1-[0-9-]+)"/.exec(output);
  if (match?.[1] !== undefined) {
    return match[1];
  }
  throw new Error(`Unable to parse current user SID from whoami output: ${output}`);
}

const SECURITY_PROBE_SCRIPT = `
param([string]$Operation, [string]$Target)
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class SecurityProbe {
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  static extern bool ConvertSecurityDescriptorToStringSecurityDescriptorW(IntPtr sd, uint rev, uint info, out IntPtr str, out uint len);
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string sddl, uint rev, out IntPtr sd, IntPtr size);
  [DllImport("advapi32.dll", SetLastError=true)]
  static extern uint GetSecurityInfo(IntPtr handle, int objectType, uint securityInfo, out IntPtr owner, out IntPtr group, out IntPtr dacl, out IntPtr sacl, out IntPtr sd);
  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode, EntryPoint="CreateFileW")]
  static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr sa, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll")]
  static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")]
  static extern IntPtr LocalFree(IntPtr hMem);

  static string ToSddl(IntPtr sd, uint info) {
    IntPtr str;
    uint len;
    if (!ConvertSecurityDescriptorToStringSecurityDescriptorW(sd, 1, info, out str, out len)) return null;
    try { return Marshal.PtrToStringUni(str); } finally { LocalFree(str); }
  }

  public static string GetSddl(string path, int objectType) {
    IntPtr h = CreateFile(path, 0x00020000 | 0x00040000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    if (h == new IntPtr(-1)) return "OPEN_FAILED:" + Marshal.GetLastWin32Error();
    try {
      IntPtr owner, group, dacl, sacl, sd;
      uint rc = GetSecurityInfo(h, objectType, 0x00000004 | 0x00000001, out owner, out group, out dacl, out sacl, out sd);
      if (rc != 0) return "SEC_FAILED:" + rc;
      try {
        string result = ToSddl(sd, 0x00000004 | 0x00000001);
        if (result == null) return "CONV_FAILED:" + Marshal.GetLastWin32Error();
        return result;
      } finally { LocalFree(sd); }
    } finally { CloseHandle(h); }
  }

  public static string CanonicalizeDacl(string sddl) {
    IntPtr sd;
    if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, 1, out sd, IntPtr.Zero)) return "CONV_IN_FAILED:" + Marshal.GetLastWin32Error();
    try {
      string result = ToSddl(sd, 0x00000004);
      if (result == null) return "CONV_OUT_FAILED:" + Marshal.GetLastWin32Error();
      return result;
    } finally { LocalFree(sd); }
  }
}
"@
switch ($Operation) {
  'PipeSddl' { $result = [SecurityProbe]::GetSddl($Target, 6) }
  'FileSddl' { $result = [SecurityProbe]::GetSddl($Target, 1) }
  'CanonicalizeDacl' { $result = [SecurityProbe]::CanonicalizeDacl($Target) }
  default { throw "Unknown operation: $Operation" }
}
if ($null -eq $result -or $result -match '^(OPEN_FAILED|SEC_FAILED|CONV_FAILED|CONV_IN_FAILED|CONV_OUT_FAILED)') {
  throw "Security probe failed: $result"
}
$result
`;

function runSecurityProbe(operation: string, target: string): string {
  const scratchDir = mkdtempSync(join(tmpdir(), 'wewant-security-probe-'));
  try {
    const scriptPath = join(scratchDir, 'security-probe.ps1');
    writeFileSync(scriptPath, SECURITY_PROBE_SCRIPT, 'utf8');
    return execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptPath,
        '-Operation',
        operation,
        '-Target',
        target,
      ],
      { encoding: 'utf8', windowsHide: true },
    ).trim();
  } finally {
    rmSync(scratchDir, { recursive: true, force: true });
  }
}

export function extractDaclFromSddl(sddl: string): string {
  const match = /D:(.*)$/.exec(sddl);
  if (match?.[1] === undefined) {
    throw new Error(`Unable to extract DACL from SDDL: ${sddl}`);
  }
  return match[1];
}

export function extractAcesFromSddl(sddl: string): string {
  const dacl = extractDaclFromSddl(sddl);
  const aceStart = dacl.indexOf('(');
  if (aceStart === -1) {
    throw new Error(`DACL has no ACE list: ${dacl}`);
  }
  return dacl.slice(aceStart);
}

export function getFileSddl(filePath: string): string {
  return runSecurityProbe('FileSddl', filePath);
}

export function getNamedPipeSddl(pipePath: string): string {
  return runSecurityProbe('PipeSddl', pipePath);
}

let cachedCanonicalAces: { sid: string; aces: string } | null = null;

export function getCanonicalCurrentUserAces(sid: string): string {
  if (cachedCanonicalAces?.sid === sid) {
    return cachedCanonicalAces.aces;
  }
  const aces = extractAcesFromSddl(runSecurityProbe('CanonicalizeDacl', `D:P(A;;FA;;;${sid})`));
  cachedCanonicalAces = { sid, aces };
  return aces;
}
