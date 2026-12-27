# Core 本地 IPC 边界与协议

- 状态：accepted（协议版本提升规则与传输实现归属由 [ADR-0008](./0008-core-operation-contract-and-transport.md) 取代）
- 日期：2026-12-16

**上下文**：[ADR-0006](./0006-process-and-mcp.md) 决定 core 持有本地 IPC 服务，宿主 shim 经运行时描述与命名管道调用 core。需要冻结运行时文件、令牌、握手与权限边界，供 Electron 壳、shim 与测试共用。

**决定**：

- core 接受调用方传入的运行时目录：桌面应用传 `%LOCALAPPDATA%\wewant-memory`，独立运行与测试传临时目录。启动时原子写出 `<runtimeDir>/runtime.json`（字段 `pipeName`、`pid`、`token`、`protocolVersion`），文件 ACL 仅当前用户可读；干净停止时仅当描述仍属于本实例（`pid` 与 `token` 匹配）才删除。
- 安装令牌按安装（运行时目录）生成一次并保存在 `<runtimeDir>/install-token`，同样仅当前用户可读；core 每次启动复用该令牌，并生成新的随机命名管道名。
- 命名管道创建后立即把 DACL 收紧为仅当前用户完全控制（Windows SDDL `D:P(A;;FA;;;<当前用户 SID>)`）。命名管道 ACL 是用户级边界；同一用户内的进程必须再通过令牌握手，令牌与会话期描述不写日志。运行时目录的文件 ACL 与命名管道 ACL 定义为 core 的 `RuntimeSecurityPort`，由 adapters 在 Windows 上查询当前用户 SID 并以 Win32 `SetKernelObjectSecurity` 收紧对象 DACL；core 不直接依赖平台 FFI。
- IPC 采用按行 JSON（NDJSON）：请求一行 `{ protocolVersion, method, token }`；响应为 `{ ok: true, result }` 或 `{ ok: false, error: ProblemDetails }`。校验顺序为请求形状 → 令牌 → `protocolVersion` → 方法；缺失令牌 `ipc.token_missing`（401）、错误令牌 `ipc.token_invalid`（401）、版本不匹配 `ipc.protocol_version_mismatch`（400，context 含 `expected`/`received`）、未知方法 `ipc.method_not_found`（404）。当前协议版本为 `1`。
- 骨架期唯一方法为 `ping`，返回 `{ pid, protocolVersion, schemaVersion }`；`schemaVersion` 是已应用的最新前向迁移名（如 `001_initial`）。
- 客户端在 core 未运行或连接失败时返回 ProblemDetails `core.not_running`（503），超时返回 `core.timeout`（504），响应不合契约返回 `ipc.invalid_response`（502）。

**理由**：把可回退的传输细节与难回退的权限、认证和版本边界分开；平台 ACL 实现留在 adapters，使 core 保持可独立运行且只依赖 shared 与端口；令牌握手把“同用户但非本安装/非本协议”的调用方明确拒绝为 ProblemDetails。

**后果**：

- 命名管道在监听创建后立即收紧 DACL，描述文件在收紧之后才写出；此前没有描述文件与令牌可用，且窗口极短。
- 新增 IPC 方法或改动握手字段需要提升 `protocolVersion` 并保持 ProblemDetails 错误码稳定。
- 不支持非 Windows 平台；运行时安全实现启动时对其它平台明确报错。

**考虑过的方案**：仅依赖 Windows 命名管道默认 DACL（默认向 Everyone/Anonymous 授予读权限，不符要求）；把令牌与描述管理放进 Electron main（独立 core 运行时无法复用）；把 IPC 客户端实现放在 shared（超出 shared 只放契约与 schema 的边界）。
