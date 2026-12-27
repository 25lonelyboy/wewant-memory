# 架构总览

- 状态：V1 基线
- 日期：2026-12-20
- 术语：[GLOSSARY.md](../../GLOSSARY.md)
- 需求：[V1 需求基线](../requirements/v1.md)
- 关键决策：[ADR-0001](../adr/0001-knowledge-source-of-truth.md) 至 [ADR-0010](../adr/0010-run-model-events-and-publish-preconditions.md)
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
│   ├── shared/        # 契约：ID、时间、ProblemDetails、日志、zod schema、core 操作契约
│   ├── ipc/           # 本地传输与运行时边界：NDJSON 服务端/客户端、事件订阅、runtime 描述与边界安全接口
│   ├── core/          # 领域与应用服务、存储与模型等端口、运行编排；不 import Electron、宿主 SDK 或传输
│   ├── adapters/      # SQLite、git CLI、模型 provider、embedding、文件系统、平台 ACL
│   ├── app/           # Electron main / preload / renderer
│   ├── mcp/           # stdio shim 与 MCP 工具定义
│   └── agent-pack/    # skills、hooks、Claude Code / Qoder 安装器、conformance 测试
├── tests/
│   ├── fixtures/      # dependency-rules 违规夹具
│   └── support/       # 共享测试辅助：临时目录、夹具 Git 仓、假 provider、Electron/MCP 启动与结果解析
├── docs/
│   ├── adr/
│   ├── agents/
│   ├── architecture/
│   ├── requirements/
│   └── research/
├── AGENTS.md
└── GLOSSARY.md
```

各包内部按职责分目录：`core/src/{domain,application,ports}`、`ipc/src/{server,client,boundary}`、`adapters/src/{sqlite,git,models,embedding}`、`app/src/{main,preload,renderer}`、`mcp/src/{shim,tools}`、`agent-pack/{skills,hooks,hosts,installers}`。

## 3. 依赖方向

- `shared` 不依赖其他包，只放契约与 schema（含 core 操作契约）。
- `ipc` 只依赖 `shared`；拥有本地传输、认证与握手校验、事件订阅、运行时描述与边界安全接口。
- `core` 只依赖 `shared` 与自身定义的端口；不 import Electron、宿主 SDK、SQLite 驱动或具体模型 SDK，也不创建 socket。
- `adapters` 依赖 `core`、`shared` 与 `ipc`，实现存储、Git、模型、embedding 与边界安全端口。
- `app` 依赖 `core`、`adapters`、`shared` 与 `ipc`；renderer 只通过 preload 暴露的类型化桥接访问由 main 转发的应用操作与事件，不直接打开数据库或文件系统。
- `mcp` 依赖 `shared` 与 `ipc`；不打开数据库，所有调用转发到 core。
- `agent-pack` 依赖 `shared` 与 `ipc`；只做 Skill 文件、hooks 薄壳与宿主配置安装，由应用向导或独立脚本调用。
- 禁止循环依赖；新增跨包依赖先更新本文件。

## 4. 进程与数据流

- renderer ↔ Electron main（contextBridge IPC：统一应用操作信封与事件转发）↔ core utility process（数据库、写队列、运行编排、操作处理）。main 经 `ipc` 客户端调用 core；utility process 的组合根装配 core 运行时、`ipc` 服务端与 adapters，core 运行时不监听端口。
- 宿主 ↔ stdio MCP shim ↔ 命名管道（每次安装令牌 + `protocolVersion` 握手）↔ core。shim 每次调用都读取 runtime 描述；运行时目录取 `WEWANT_MEMORY_RUNTIME_DIR`，未设置时默认 `%LOCALAPPDATA%\wewant-memory`（无 `LOCALAPPDATA` 时回退到 `~/AppData/Local/wewant-memory`）。shim 不直接访问数据库或知识包存储；操作契约、握手兼容与事件订阅见 [ADR-0008](../adr/0008-core-operation-contract-and-transport.md)。
- 宿主 hooks ↔ 薄壳脚本 ↔ 同一命名管道 ↔ core；应用不可用时 fail-open（exit 0）。
- core 经订阅通道推送领域事件与运行进度，事件只做通知、权威状态经操作查询；renderer 由 main 转发事件后失效并重新查询。
- 运行时描述文件：`%LOCALAPPDATA%\wewant-memory\runtime.json`，含管道名、pid、令牌、`protocolVersion`，按用户收紧 ACL，退出时删除；品牌名确定后调整目录。组合根接受调用方传入的运行时目录（桌面应用传上述目录，独立运行与测试传临时目录），协议与权限细节见 [ADR-0007](../adr/0007-core-ipc-boundary.md) 与 [ADR-0008](../adr/0008-core-operation-contract-and-transport.md)。
- Electron main 管窗口、托盘、单实例锁与生命周期；托盘存活时 core 继续运行；显式退出停止 core。桌面应用与 shim 一样取 `WEWANT_MEMORY_RUNTIME_DIR`（默认 `%LOCALAPPDATA%\wewant-memory`）作为运行时与数据目录，Electron `userData` 放在其下 `electron/` 子目录，使单实例锁按运行时目录隔离。

## 5. 存储、快照与检索

模型与流程见 [ADR-0005](../adr/0005-storage-and-concurrency.md)、[ADR-0009](../adr/0009-storage-seam-and-transactions.md) 与 [ADR-0010](../adr/0010-run-model-events-and-publish-preconditions.md)，要点：

- SQLite WAL + `busy_timeout=10000` + `BEGIN IMMEDIATE`；core 内单一写队列；页级 LLM 并发 2–3、写回串行、知识卡发布串行；模型调用不与写事务重叠。
- 一个安装一个 SQLite 数据库，按 `project_id` 分区；知识包以 `(项目, ref, 输出语言)` 为坐标，V1 只维护当前检出 ref 与单一输出语言。
- schema、SQL、迁移与迁移前备份在 adapters；core 定义按领域 store 拆分的存储端口与显式工作单元，发布切指针、CAS、GC 保留、回滚等不变式在 core 的事务编排内执行。
- 版本化内容 + 不可变快照清单（`item`、`item_version`、`snapshot`、`snapshot_item`、`snapshot_relation`、`item_baseline`、`audit_event`）；发布与回滚只切指针；默认保留最近 20 个发布快照，未引用版本延迟 GC。生成运行按知识域批次发布快照，Agent 写入每次写生成新快照。
- 检索为 FTS5 + sqlite-vec 混合，只索引当前发布快照；索引维护与发布指针切换同事务，混合排序与融合策略在 core；向量按 `content_hash + embedding_model_id + 维度 + 预处理版本` 缓存，切换 embedding 后重建索引并在完成前降级为仅 FTS；写操作必须携带读返回的 `expected_version`（CAS）。
- 运行（全量生成、增量更新、导入）是一等持久化对象，带检查点、失败项、用量与来源映射；增量按 Git 差异与来源映射选择受影响单元；自动更新跳过编辑产生的当前版本，所有运行的批次发布都按 `expected_version` 保护并发编辑。
- 导出从快照清单确定性投影，manifest 带 `format_version`、`snapshot_id`、`baseline_commit` 与内容哈希。

## 6. 跨边界契约与版本

- ID：UUIDv7。时间：存 UTC，跨边界用 ISO 8601。错误：RFC 9457 ProblemDetails + 扩展 `code`/`context`；MCP 工具错误在错误结果中携带 ProblemDetails。
- 日志：结构化运行日志用 pino JSON，仅本地，默认脱敏，不含密钥与正文；进程级启动/退出失败的纯文本诊断可写 stderr（MCP shim 的 stdout 承载 stdio 协议，必须走 stderr），不视为结构化运行日志。契约 schema：zod，放 `shared`；core 操作契约（入参/出参、读写分类、能力标签、超时与大小上限）是跨进程能力的唯一登记点。
- 设置：非密钥设置存库；密钥只进系统钥匙串。数据目录：`%LOCALAPPDATA%\wewant-memory`。
- 应用 SemVer；DB 前向编号迁移（Kysely Migrator），迁移前自动备份，不维护下行迁移。
- `protocolVersion` 只在认证、帧格式、握手字段等破坏性变更时提升，新增操作不提升；握手结果返回协议、应用与 schema 版本及支持的操作清单；事件订阅只做通知、不持久化重放。导出格式带 `format_version`。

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

## 9. 测试与 CI

- 单元：Vitest。集成：临时 SQLite + 夹具 Git 仓 + 假模型与假 embedding provider。端到端：Playwright 跑 Electron 与“宿主 → shim → core”链路。宿主安装器：`agent-pack` conformance 测试。
- 测试不联网、可重复；导出与检索用固定夹具断言。
- CI：GitHub Actions Windows；`pull_request` 与 `push`（仅 `main`）跑 typecheck、lint、test、build。
- 暂不设硬覆盖率门槛；新增行为必须带测试，覆盖报告用于观察。

## 10. 打包与运行

- electron-builder 产出 Windows x64 未签名 NSIS 安装包，可选便携 zip；V1 不做应用自身的自动更新；代码签名留到有证书后。
- 应用单实例；关闭窗口进托盘，显式退出停止 core。

## 11. 待定

- 许可与开源策略。
- 应用名与品牌。
- 性能与容量目标。
- UI 信息架构细节。
- 代码签名证书。
