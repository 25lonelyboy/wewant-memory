# 技术栈：TypeScript 单语言与 Electron 桌面壳

- 状态：accepted
- 日期：2026-12-14

**上下文**：产品是 Windows 优先的桌面应用，需要托盘与后台长任务、本地库与快照、全文与向量检索、内置离线 embedding、MCP 工具面、两个宿主的插件安装与 Markdown 浏览。候选包括 TypeScript/Electron、.NET/Avalonia、Tauri/Rust、Python/Qt。

**决定**：全栈 TypeScript 单语言：Electron（main + preload + React renderer）+ Node core + stdio MCP shim + SQLite（better-sqlite3）+ ONNX embedding；用 pnpm workspace 组织多包；LLM 编排自研，基于官方 OpenAI/Anthropic SDK 与 zod，不引入 LangChain/LlamaIndex。

**理由**：官方 MCP 与 LLM SDK 最完整；React 生态让知识浏览、设置向导与安装器迭代最快；UI、core、MCP、导出器同语言，契约用 zod 共享，避免 mem0 式双写；Vitest/Playwright 与夹具仓库的可验证性最好。

**后果**：

- 安装包约 150–250MB、内存占用高于原生壳；`better-sqlite3`、`onnxruntime-node` 等原生模块需按 Electron ABI 重建。
- 必须执行 Electron 安全基线：`contextIsolation`、禁用 `nodeIntegration`、renderer 不直接访问数据库或文件系统。
- 团队若以 .NET 为主，长期维护成本会高于 .NET 栈。

**考虑过的方案**：.NET + Avalonia/WebView2（团队栈契合、Windows 原生，但 LLM/MCP 生态薄、Mermaid 需嵌 WebView2、UI 迭代慢）；Tauri 2 + Rust（体积最小，但 Rust 编排成本与生态风险高）；Python + Qt（RAG 迭代快，桌面产品化弱）。
