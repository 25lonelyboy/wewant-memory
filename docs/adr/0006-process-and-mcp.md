# 进程模型与 MCP 接入

- 状态：accepted（本地 IPC 服务由 [ADR-0008](./0008-core-operation-contract-and-transport.md) 细化：传输归 `ipc` 模块，由组合根装配）
- 日期：2026-12-14

**上下文**：应用需要关闭窗口后继续长任务、单点持有数据库、向 Claude Code 与 Qoder 暴露 stdio MCP，并在应用未运行时明确报错；未来可能增加 CLI 或 daemon。

**决定**：

- Electron main 负责窗口、托盘、生命周期与单实例锁；core 以 utility process 运行，持有数据库、写队列、生成队列与本地 IPC 服务。`core` 同时是可独立运行的库，供未来 CLI/daemon 复用。
- 宿主启动薄的标准输入输出 MCP shim（Node 进程）：读取运行时描述文件（命名管道名、pid、每次安装令牌、`protocolVersion`），通过命名管道调用 core；应用未运行或协议版本不匹配时快速返回 MCP 错误。
- hooks 同样是薄壳，经同一 IPC 调用 core；应用不可用时 fail-open（exit 0）。Skills 由安装向导写成宿主用户级文件。
- renderer 只做 UI，经带类型的 IPC 访问 main/core，不直接打开数据库或文件系统。
- 宿主适配器放在 `agent-pack`：安装向导按宿主的用户级配置格式写入，带归属标记、原子写、幂等与外科式卸载；保留用户既有条目，绝不整文件打日志，绝不覆盖他人条目。

**理由**：UI 不被长任务与 CPU 密集任务阻塞；数据库单点写者，避免多进程 SQLite 竞争；应用未运行时返回错误是自然语义；core 作为库为 CLI/daemon 留接缝；宿主差异被隔离在两个适配器与 conformance 测试中。

**后果**：

- 多一层 IPC 与运行时描述文件；命名管道需要按用户收紧 ACL，并防止令牌泄漏。
- 宿主适配器的差异（配置路径、timeout 单位、stdio `type` 字段）必须由安装端到端测试覆盖；Qoder 用户级 hooks 是否被 Desktop 拾取尚未实测。
- 显式退出停止 core；托盘不退出。MCP shim 不直接访问数据库。

**考虑过的方案**：全部放在 Electron 主进程（简单但长任务会卡 UI）；独立 daemon（生命周期与打包更复杂）；应用内 HTTP MCP（宿主兼容性未验证）。
