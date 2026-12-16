# 架构总览

- 状态：V1 基线
- 日期：2026-12-14
- 术语：[GLOSSARY.md](../../GLOSSARY.md)
- 需求：[V1 需求基线](../requirements/v1.md)
- 关键决策：[ADR-0001](../adr/0001-knowledge-source-of-truth.md) 至 [ADR-0007](../adr/0007-core-ipc-boundary.md)
- 协作规范：[collaboration.md](../agents/collaboration.md)
- 宿主契约：[2026-12-13-host-contracts.md](../research/2026-12-13-host-contracts.md)

## 1. 技术栈

- 运行时：TypeScript 单语言；Electron（main + preload + React renderer）+ Node core + stdio MCP shim。
- UI：Vite + React；Tailwind + shadcn/ui；TanStack Query 管异步状态，Zustand 管局部状态；Markdown 用 react-markdown + remark-gfm + Shiki，Mermaid 用 mermaid。
- 数据：SQLite（better-sqlite3）+ FTS5 + sqlite-vec；Kysely 查询与前向迁移；随安装包分发量化多语言 embedding 模型（约 30–50MB、384 维，具体选型经基准 spike 决定）。
- 生成编排：自研轻量编排，基于官方 OpenAI/Anthropic SDK 与 zod；不引入 LangChain/LlamaIndex。
- 工程：pnpm workspace、tsdown（或 tsup）、Vitest、Playwright、electron-vite、electron-builder、ESLint + Prettier。
- 决策依据见 [ADR-0004](../adr/0004-tech-stack.md)、[ADR-0005](../adr/0005-storage-and-concurrency.md)、[ADR-0006](../adr/0006-process-and-mcp.md)。

## 2. 目录结构

```
.
├── packages/
│   ├── shared/        # 契约：ID、时间、ProblemDetails、日志、zod schema、runtime 描述
│   ├── core/          # 领域与应用服务、端口；不 import Electron 或宿主 SDK
│   ├── adapters/      # SQLite、git CLI、模型 provider、embedding、文件系统
│   ├── app/           # Electron main / preload / renderer
│   ├── mcp/           # stdio shim 与 MCP 工具定义
│   └── agent-pack/    # skills、hooks、Claude Code / Qoder 安装器、conformance 测试
├── tests/
│   └── fixtures/      # 小型 Git 夹具仓库
├── docs/
│   ├── adr/
│   ├── agents/
│   ├── architecture/
│   ├── requirements/
│   └── research/
├── AGENTS.md
└── GLOSSARY.md
```

各包内部按职责分目录：`core/src/{domain,application,ports}`、`adapters/src/{sqlite,git,models,embedding}`、`app/src/{main,preload,renderer}`、`mcp/src/{shim,tools}`、`agent-pack/{skills,hooks,hosts,installers}`。

## 3. 依赖方向

- `shared` 不依赖其他包，只放契约与 schema。
- `core` 只依赖 `shared` 与自身定义的端口；不 import Electron、宿主 SDK、SQLite 驱动或具体模型 SDK。
- `adapters` 依赖 `core` 与 `shared`，实现存储、Git、模型、embedding 端口。
- `app` 依赖 `core`、`adapters`、`shared`；renderer 只通过 preload 暴露的类型化 IPC 访问能力，不直接打开数据库或文件系统。
- `mcp` 依赖 `shared` 与 IPC 客户端契约；不打开数据库，所有调用转发到 core。
- `agent-pack` 依赖 `shared`；只做 Skill 文件、hooks 薄壳与宿主配置安装，由应用向导或独立脚本调用。
- 禁止循环依赖；新增跨包依赖先更新本文件。

## 4. 进程与数据流

- renderer ↔ Electron main（contextBridge IPC）↔ core utility process（数据库、写队列、生成、IPC 服务）。
- 宿主 ↔ stdio MCP shim ↔ 命名管道（每次安装令牌 + `protocolVersion`）↔ core。shim 每次调用都读取 runtime 描述；运行时目录取 `WEWANT_MEMORY_RUNTIME_DIR`，未设置时默认 `%LOCALAPPDATA%\wewant-memory`（无 `LOCALAPPDATA` 时回退到 `~/AppData/Local/wewant-memory`）。shim 不直接访问数据库或知识包存储，协议版本握手由 core 判定。
- 宿主 hooks ↔ 薄壳脚本 ↔ 同一命名管道 ↔ core；应用不可用时 fail-open（exit 0）。
- 运行时描述文件：`%LOCALAPPDATA%\wewant-memory\runtime.json`，含管道名、pid、令牌、`protocolVersion`，按用户收紧 ACL，退出时删除；品牌名确定后调整目录。core 接受调用方传入的运行时目录（桌面应用传上述目录，独立运行与测试传临时目录），协议与权限细节见 [ADR-0007](../adr/0007-core-ipc-boundary.md)。
- Electron main 管窗口、托盘、单实例锁与生命周期；托盘存活时 core 继续运行；显式退出停止 core。桌面应用与 shim 一样取 `WEWANT_MEMORY_RUNTIME_DIR`（默认 `%LOCALAPPDATA%\wewant-memory`）作为运行时与数据目录，Electron `userData` 放在其下 `electron/` 子目录，使单实例锁按运行时目录隔离。

## 5. 存储、快照与检索

模型与流程见 [ADR-0005](../adr/0005-storage-and-concurrency.md)，要点：

- SQLite WAL + `busy_timeout=10000` + `BEGIN IMMEDIATE`；core 内单一写队列；页级 LLM 并发 2–3、写回串行、知识卡发布串行。
- 版本化内容 + 不可变快照清单（`item`、`item_version`、`snapshot`、`snapshot_item`、`snapshot_relation`、`item_baseline`、`audit_event`）；发布与回滚只切指针；默认保留最近 20 个发布快照，未引用版本延迟 GC。
- 检索为 FTS5 + sqlite-vec 混合，只索引当前发布快照；向量按 `content_hash` 缓存；写操作必须携带读返回的 `expected_version`（CAS）。
- 导出从快照清单确定性投影，manifest 带 `format_version`、`snapshot_id`、`baseline_commit` 与内容哈希。

## 6. 跨边界契约与版本

- ID：UUIDv7。时间：存 UTC，跨边界用 ISO 8601。错误：RFC 9457 ProblemDetails + 扩展 `code`/`context`；MCP 工具错误在错误结果中携带 ProblemDetails。
- 日志：pino JSON，仅本地，默认脱敏，不含密钥与正文。契约 schema：zod，放 `shared`。
- 设置：非密钥设置存库；密钥只进系统钥匙串。数据目录：`%LOCALAPPDATA%\wewant-memory`。
- 应用 SemVer；DB 前向编号迁移（Kysely Migrator），迁移前自动备份，不维护下行迁移。
- shim 与 core 通过运行时描述文件的 `protocolVersion` 握手，不匹配直接报错；导出格式带 `format_version`。

## 7. Agent 集成与宿主契约

- 宿主：Claude Code、Qoder。用户级配置路径、hooks 事件、注入格式与差异见 [宿主契约](../research/2026-12-13-host-contracts.md)。
- 交付面：MCP 读写工具（读写两组可分别关闭）、SessionStart/SubagentStart 注入（知识卡标题树 + Digest 概览，≤3KB）、Stop 回合结算（不支持时降级为下一次编辑时结算）、`knowledge-edit` 与 `knowledge-use` 两个 Skill。
- 安装向导：一键写入 MCP 配置、Skill 与 hooks，支持卸载与只读模式；归属标记、原子写、幂等、外科式卸载，保留用户既有条目。
- 共存：检测 Qoder 内置 RepoWiki，建议目标项目关闭内置；工具使用独立前缀，不修改 Qoder 数据。
- 宿主契约中尚未实测的项目（Qoder 用户级 hooks 拾取、stdio `type` 字段、注入载荷）在安装端到端验证前按风险处理。

## 8. 演进边界

- 只形式化 V1 已知变体：生成 provider（OpenAI-compatible / Anthropic）、embedding（内置 / 线上）、宿主适配器（Claude Code / Qoder）、知识域编译器（Wiki / 知识卡 / Digest）。
- 未来能力只在文档与 ADR 留接缝，不预建抽象：多分支、远程克隆、服务端同步、CLI、提案层、eval、更多宿主、多语言并行。
- 不为假设性需求增加抽象层或配置开关。

## 9. 骨架期范围

骨架期只立可强制约束，不含业务用例：

1. pnpm workspace 与包骨架、严格 TS、lint/format、CI。
2. `shared` 契约（ID、时间、ProblemDetails、日志、zod、runtime 描述）。
3. `core` 生命周期、端口、时钟。
4. SQLite 迁移器、WAL、单写队列与初始迁移。
5. Electron 壳：单实例锁、窗口、托盘、显式退出、core utility process、renderer 握手。
6. MCP shim：stdio、`ping` 工具、运行时发现、命名管道鉴权、应用未运行与版本不匹配报错。
7. 测试夹具：临时 SQLite、夹具 Git 仓、假模型与假 embedding provider。
8. 每个切片一条红绿证明。

骨架期不做：生成流水线、三件套数据模型与业务表、真实 embedding 模型、宿主安装器、业务 UI 页面。

## 10. 测试与 CI

- 单元：Vitest。集成：临时 SQLite + 夹具 Git 仓 + 假模型与假 embedding provider。端到端：Playwright 跑 Electron 与“宿主 → shim → core”链路。宿主安装器：`agent-pack` conformance 测试。
- 测试不联网、可重复；导出与检索用固定夹具断言。
- CI：GitHub Actions Windows，PR 与 push 跑 typecheck、lint、test、build。
- 暂不设硬覆盖率门槛；新增行为必须带测试，覆盖报告用于观察。

## 11. 打包与运行

- electron-builder 产出 Windows x64 未签名 NSIS 安装包，可选便携 zip；V1 不做应用自身的自动更新；代码签名留到有证书后。
- 应用单实例；关闭窗口进托盘，显式退出停止 core。

## 12. 待定

- 许可与开源策略。
- 应用名与品牌。
- 性能与容量目标。
- UI 信息架构细节。
- 代码签名证书。
