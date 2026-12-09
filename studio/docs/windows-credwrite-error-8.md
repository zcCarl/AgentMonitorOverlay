# Windows 保存第三方 Claude 渠道时报 CredWrite failed: 8

## 现象和结论

在 AMO Studio 的「设置 → 模型」添加第三方 Claude 渠道，填入网址和 Key，点击「添加」后出现：

> 使用"2"个参数调用"Write"时发生异常:"CredWrite failed: 8"

本机在同配置的 Windows API 调用中，用 **100 字节的随机字母**就能复现 `8`。2000 和 2560 字节也是 `8`，从 2561 字节起的三个样本则返回 `1783`。原 Key 经 AMO 的首尾空白处理后只有 **67 个 UTF-8 字节**，可以排除本次报错由 Key 超过 2560 字节导致。

`8` 是 `ERROR_NOT_ENOUGH_MEMORY`。目前已定位到 Windows 普通凭据写入失败，触发该错误的系统内部条件仍待定位。现有证据无法判断是物理内存不足。 [CredWriteW](https://learn.microsoft.com/en-us/windows/win32/api/wincred/nf-wincred-credwritew) · [CREDENTIALW 的大小上限](https://learn.microsoft.com/en-us/windows/win32/api/wincred/ns-wincred-credentialw)

## 2026-12-09 复查：这个 Windows 用户的凭据集合满了（已删除验证）

用 `CredEnumerateW` 只读统计（不读内容，不打印完整目标名），再用测试专用目标写入后立即删除并复查：

- 本用户共 388 条凭据，凭据内容、属性和名字合计约 521,164 字节，接近 512 KiB（524,288）。
- 其中 370 条是普通凭据 `auth-tokens:<数字 id>`（UserName 同样是 `auth-tokens:…`，没有备注和属性），持久化方式为企业（漫游），合计约 493 KB，对应 `%APPDATA%\Microsoft\Credentials` 下 375 个文件。写入时间从 2026-09-16 到 2026-10-11 09:30，约每天 10 条，此后再没有新写入。仓库里没有代码写这个目标，它们来自本机的另一个程序。
- 新写入不论大小都失败：1、8、16、32、64、100 字节（本机持久化）都返回 `8`，1 字节的会话级凭据也返回 `8`。超过 2560 字节返回 `1783`，是单条大小校验先挡掉了。

结论：失败和 AMO 的写法、Key 的内容都无关，是这个用户的凭据集合放不下新条目。

处理（用户同意后）：370 条 `auth-tokens:*` 先用 DPAPI（只有当前 Windows 用户能解开）备份到 `%USERPROFILE%\amo-credential-backup\auth-tokens-<时间>.bin`，读回校验后逐条删除，每条都复查已不存在，其他 18 条没动。删除后 1 到 100 字节的样本全部写入成功，`credentials.test.ts` 3/3 通过。以后再遇到 `CredWrite failed: 8`，先统计凭据总量（上面的只读方法），看是不是又被某个程序写满了。

## 本机环境

- Windows 11 Pro 24H2，内部版本 `26100.2033`。`OSVersion` 返回 `10.0.26100.0`，注册表 `ProductName` 显示 `Windows 10 Pro`，按构建号识别版本。 [Windows 11 版本信息](https://learn.microsoft.com/windows/release-health/windows11-release-information)
- `VaultSvc` 正在运行，启动类型为 `Manual`。
- `HKLM\SYSTEM\CurrentControlSet\Control\Lsa\DisableDomainCreds` 为 `0`。
- Key 由用户在本机测量。67 字符、67 个 UTF-8 字节，首尾没有空白，读入内容没有空格或换行。头尾各 4 个字符通过常见 Token 字符检查。

## 实测结果

所有样本都是 UTF-8 随机字母。调用参数为 `Type=1`（普通凭据）、`Persist=2`（本机）、`UserName="amo-studio"`、`Flags=0`。沙箱外复测使用用户明确授权的当前 Windows 令牌，该令牌带管理员权限。

| 凭据目标 | 写入字节数 | Codex 沙箱内 | 沙箱外复测 |
| --- | ---: | --- | --- |
| `AmoDiagTest/1` | 100 | 失败 `1312` | 失败 `8` |
| `AmoDiagTest/2` | 2000 | 失败 `1312` | 失败 `8` |
| `AmoDiagTest/3` | 2560 | 失败 `1312` | 失败 `8` |
| `AmoDiagTest/4` | 2561 | 失败 `1783` | 失败 `1783` |
| `AmoDiagTest/5` | 3000 | 失败 `1783` | 失败 `1783` |
| `AmoDiagTest/6` | 5000 | 失败 `1783` | 失败 `1783` |
| `AmoDiagTest/7` | 67 | — | 未执行，范围内基准档已失败 |

`1312`（`ERROR_NO_SUCH_LOGON_SESSION`）表示调用令牌的登录会话不存在或没有可用凭据集。排查原始错误以沙箱外结果为准。`1783` 对应 `RPC_X_BAD_STUB_DATA`。 [CredWriteW 返回值](https://learn.microsoft.com/en-us/windows/win32/api/wincred/nf-wincred-credwritew) · [Win32 错误码 1783](https://learn.microsoft.com/en-us/windows/win32/debug/system-error-codes--1700-3999-)

两轮都调用了 `CredDeleteW`，随后逐条用 `CredReadW` 确认 `AmoDiagTest/1` 至 `/6` 返回 `1168`（条目不存在）。测试仅访问这些随机凭据目标，系统设置、组策略及服务均未改动。

## 接手排查

1. 先在故障机上用与 AMO Host 相同的 Windows 用户和登录令牌跑下方脚本。再用一台能正常保存渠道的机器跑同脚本。重点对比 100 字节档。当前只验证了测试进程的令牌，尚未直接比对 AMO Host 的令牌。
2. 从渠道创建走到 `applySecrets` 和 `store.write`。Host 通过环境变量把 Key 交给 Windows PowerShell，在写入前去除首尾空白并编码为 UTF-8。排查时仅记录错误码、字节数和必要的进程上下文。 [渠道保存实现](../packages/host/src/runtime/channels.ts#L358) · [Windows 写入实现](../packages/host/src/runtime/credentials.ts#L89) · [PowerShell 启动实现](../packages/host/src/runtime/credentials.ts#L178)
3. 定位后，用普通凭据短样本写入成功和删除成功验证系统路径，再验证 AMO 能添加、读取并删除测试渠道。超长输入和 Windows 写入失败各自保留可识别的错误反馈。

## 最小复现脚本

在故障机上打开 Windows PowerShell，整段执行。100 字节用于复现 `8`，2561 字节用于对照超长返回码。脚本遇到已有同名目标会在写入前停下，写入尝试后会立即删除并复查。`Write=0` 表示写入成功，`ReadAfterDelete=1168` 表示清理完成。

```powershell
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class AmoDiag {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct CRED { public int Flags; public int Type; public string TargetName; public string Comment;
    public long LastWritten; public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist;
    public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName; }
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CredWriteW(ref CRED c, int f);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CredReadW(string t, int type, int f, out IntPtr c);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CredDeleteW(string t, int type, int f);
  [DllImport("advapi32.dll")] public static extern void CredFree(IntPtr p);
  public static int Check(string t) {
    IntPtr p;
    if (!CredReadW(t, 1, 0, out p)) return Marshal.GetLastWin32Error();
    CredFree(p);
    return 0;
  }
  public static int Delete(string t) {
    return CredDeleteW(t, 1, 0) ? 0 : Marshal.GetLastWin32Error();
  }
  public static int Write(string t, int size) {
    var random = new Random();
    var letters = new char[size];
    for (int i = 0; i < size; i++) letters[i] = (char)('a' + random.Next(26));
    var b = Encoding.UTF8.GetBytes(letters);
    var c = new CRED(); c.Type = 1; c.TargetName = t; c.UserName = "amo-studio"; c.Persist = 2;
    c.CredentialBlobSize = b.Length; c.CredentialBlob = Marshal.AllocHGlobal(b.Length);
    try {
      Marshal.Copy(b, 0, c.CredentialBlob, b.Length);
      return CredWriteW(ref c, 0) ? 0 : Marshal.GetLastWin32Error();
    } finally { Marshal.FreeHGlobal(c.CredentialBlob); }
  }
}
'@
$sizes = @(100,2561)
$rows = @()
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $target = "AmoDiagTest/$($i + 1)"
  $before = [AmoDiag]::Check($target)
  if ($before -ne 1168) { throw "Preflight $target returned $before. No write attempted for that target." }
}
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $target = "AmoDiagTest/$($i + 1)"
  try {
    $write = [AmoDiag]::Write($target, $sizes[$i])
    $read = [AmoDiag]::Check($target)
  } finally {
    $delete = [AmoDiag]::Delete($target)
    $after = [AmoDiag]::Check($target)
    if ($after -ne 1168) { Write-Warning "Cleanup not confirmed for $target. Delete=$delete ReadAfter=$after" }
  }
  $rows += [pscustomobject]@{Target=$target;Bytes=$sizes[$i];Write=$write;ReadAfterWrite=$read;Delete=$delete;ReadAfterDelete=$after}
}
$rows | ConvertTo-Json -Compress
```
