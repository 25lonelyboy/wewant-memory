import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface FileAclRule {
  sid: string;
  inherited: boolean;
}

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

export function getFileAclRules(filePath: string): FileAclRule[] {
  const escaped = filePath.replaceAll("'", "''");
  const script = [
    `$rules = (Get-Acl -LiteralPath '${escaped}').Access`,
    '$rules | ForEach-Object {',
    "  $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value + '|' + $_.IsInherited",
    '}',
  ].join('\n');
  const output = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', windowsHide: true },
  );
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const [sid, inherited] = line.split('|');
      if (sid === undefined || inherited === undefined) {
        throw new Error(`Unexpected PowerShell ACL line: ${line}`);
      }
      return { sid, inherited: inherited === 'True' };
    });
}

const PIPE_SDDL_SCRIPT = `
param([string]$PipePath)
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class PipeSecurityProbe {
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  static extern bool ConvertSecurityDescriptorToStringSecurityDescriptorW(IntPtr sd, uint rev, uint info, out IntPtr str, out uint len);
  [DllImport("advapi32.dll", SetLastError=true)]
  static extern uint GetSecurityInfo(IntPtr handle, int objectType, uint securityInfo, out IntPtr owner, out IntPtr group, out IntPtr dacl, out IntPtr sacl, out IntPtr sd);
  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode, EntryPoint="CreateFileW")]
  static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr sa, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll")]
  static extern bool CloseHandle(IntPtr h);
  public static string GetSddl(string path) {
    IntPtr h = CreateFile(path, 0x00020000 | 0x00040000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    if (h == new IntPtr(-1)) return "OPEN_FAILED:" + Marshal.GetLastWin32Error();
    try {
      IntPtr owner, group, dacl, sacl, sd;
      uint rc = GetSecurityInfo(h, 6, 0x00000004 | 0x00000001, out owner, out group, out dacl, out sacl, out sd);
      if (rc != 0) return "SEC_FAILED:" + rc;
      IntPtr str;
      uint len;
      if (!ConvertSecurityDescriptorToStringSecurityDescriptorW(sd, 1, 0x00000004 | 0x00000001, out str, out len)) return "CONV_FAILED:" + Marshal.GetLastWin32Error();
      return Marshal.PtrToStringUni(str);
    } finally { CloseHandle(h); }
  }
}
"@
$result = [PipeSecurityProbe]::GetSddl($PipePath)
if ($result.StartsWith("OPEN_FAILED") -or $result.StartsWith("SEC_FAILED") -or $result.StartsWith("CONV_FAILED")) {
  throw $result
}
$result
`;

export function getNamedPipeSddl(pipePath: string): string {
  const scratchDir = mkdtempSync(join(tmpdir(), 'wewant-pipe-acl-'));
  try {
    const scriptPath = join(scratchDir, 'pipe-sddl.ps1');
    writeFileSync(scriptPath, PIPE_SDDL_SCRIPT, 'utf8');
    return execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptPath,
        '-PipePath',
        pipePath,
      ],
      { encoding: 'utf8', windowsHide: true },
    ).trim();
  } finally {
    rmSync(scratchDir, { recursive: true, force: true });
  }
}
