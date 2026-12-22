// SPDX-License-Identifier: Apache-2.0
// The PowerShell that calls the Windows credential functions. It is a constant: no name and no secret is ever written
// into it. It reads three lines from standard input (operation, target, value) and, for `get`, prints the value.
// Exit codes: 0 done, 2 no such credential, 3 a Windows error (its number on stderr).

export const WINDOWS_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$source = @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class MbCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Credential {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }

  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredReadW(string target, uint type, uint flags, out IntPtr credential);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredWriteW(ref Credential credential, uint flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredDeleteW(string target, uint type, uint flags);
  [DllImport("advapi32.dll")]
  static extern void CredFree(IntPtr buffer);

  const uint Generic = 1;
  const uint LocalMachine = 2;

  public static int Read(string target, out string value) {
    value = null;
    IntPtr pointer;
    if (!CredReadW(target, Generic, 0, out pointer)) return Marshal.GetLastWin32Error();
    try {
      Credential c = (Credential)Marshal.PtrToStructure(pointer, typeof(Credential));
      byte[] bytes = new byte[c.CredentialBlobSize];
      if (bytes.Length > 0) Marshal.Copy(c.CredentialBlob, bytes, 0, bytes.Length);
      value = Encoding.ASCII.GetString(bytes);
      return 0;
    } finally {
      CredFree(pointer);
    }
  }

  public static int Write(string target, string user, string value) {
    byte[] bytes = Encoding.ASCII.GetBytes(value);
    Credential c = new Credential();
    c.Type = Generic;
    c.TargetName = target;
    c.UserName = user;
    c.Persist = LocalMachine;
    c.CredentialBlobSize = (uint)bytes.Length;
    c.CredentialBlob = Marshal.AllocHGlobal(bytes.Length);
    try {
      Marshal.Copy(bytes, 0, c.CredentialBlob, bytes.Length);
      return CredWriteW(ref c, 0) ? 0 : Marshal.GetLastWin32Error();
    } finally {
      Marshal.FreeHGlobal(c.CredentialBlob);
    }
  }

  public static int Delete(string target) {
    return CredDeleteW(target, Generic, 0) ? 0 : Marshal.GetLastWin32Error();
  }
}
'@
Microsoft.PowerShell.Utility\\Add-Type -TypeDefinition $source
$operation = [Console]::In.ReadLine()
$target = [Console]::In.ReadLine()
$value = [Console]::In.ReadLine()
$found = $null
if ($operation -eq 'get') { $code = [MbCred]::Read($target, [ref]$found) }
elseif ($operation -eq 'set') { $code = [MbCred]::Write($target, $target.Substring($target.IndexOf(':') + 1), $value) }
elseif ($operation -eq 'delete') { $code = [MbCred]::Delete($target) }
else { $code = 87 }
if ($code -eq 0) {
  if ($operation -eq 'get') { [Console]::Out.Write($found) }
  exit 0
}
# 1168: ERROR_NOT_FOUND
if ($code -eq 1168) { exit 2 }
[Console]::Error.WriteLine("win32=$code")
exit 3
`;
