# 协作规范

适用于人类协作者与在仓库中工作的 Agent。工单操作见 [issue-tracker.md](./issue-tracker.md)，标签见 [triage-labels.md](./triage-labels.md)，术语见 [GLOSSARY.md](../../GLOSSARY.md)。

## 1. 工单优先

- 每个代码变更对应一个 GitHub issue；没有 issue 先建，或先与维护者确认。
- `ready-for-agent` 的 issue 必须写清：目标、验收标准、涉及的文件或包、明确的非目标。
- 涉及 `shared` 跨边界契约 schema 的 `ready-for-agent` issue 必须写明字段名、错误码、校验顺序与归属语义（例如事件 `seq` 由谁产生、未知操作与未允许操作如何区分）；未写清时先在讨论中冻结再实现。
- 用现有五类 triage 标签；父子关系与阻塞关系按 [issue-tracker.md](./issue-tracker.md) 处理。
- 关闭 issue 前先评论说明结果与验证方式。

## 2. 单向门与双向门

- 单向门：难回退、跨边界、影响数据结构、协议或权限的决定。先落 ADR，再实现；issue 与 PR 标注“单向门”。
- 双向门：可低成本回退的实现细节，直接做，不要求 ADR。
- 每批最多审 3 个单向门，避免一次决策过载。
- 涉及跨包契约、进程/IPC、权限或数据 schema 的改动，实现前先读相关 ADR 并确认归属：`shared` 只放契约与 schema（含 core 操作契约）；`ipc` 拥有本地传输、握手校验与运行时边界；平台 FFI、系统 ACL 与外部命令只在 `adapters`；领域不变式与能力判定在 `core`。ADR 未覆盖的单向门先停，落 ADR 后再写实现。

## 3. 本地提交与推送

- Agent 只在用户明确要求时做本地提交；只暂存点名范围的路径，不把无关改动扫进来。
- Agent 绝不执行 push、开 PR、合并或改远端，除非用户明确授权。
- 每个切片从最新 `main` 建 feature 分支，提交落在 feature 分支；首次推送用 `git push -u origin HEAD:<branch>`，避免把 upstream 设为 `origin/main`。
- 切片开工前先核对当前分支与工作区：运行 `git status`、`git branch -vv` 与 `gh pr list --state all --head <branch>`；若当前分支在 `main`、已关联已合并 PR 或上游已删，先从最新 `main` 新建 feature 分支；不沿用上一会话的已合并分支。
- 讨论或 ADR 会话产生文档改动但未获提交授权时，结束前明确提示并建议先落到独立 `docs/...` 分支；后续切片不得携带跨会话未提交文档。
- 推送代码变更走 feature 分支 + PR；`main` 始终保持可构建。
- 提交信息用 Conventional Commits：`type(scope): 中文摘要`。type 用 `feat/fix/docs/refactor/test/chore/perf/build/ci`；scope 用包名、`workspace`（根级跨包改动）或 `docs`（如 `core/adapters/shared/app/mcp/agent-pack/workspace/docs`）。正文说明“为什么”。

## 4. PR

- PR 单位是可评审切片，可跨 issue；不要把每个小任务拆成单独 PR。
- PR 正文按 `.github/pull_request_template.md`：`Summary`（Why / What）、`Evidence`（Before / After）、`Merge Danger`（Door / Blast Radius）；用 `Closes #n` 关联 issue。
- 关联 issue；不含密钥与用户配置原文。
- `main` 受 ruleset 保护：必须经 PR、required status check `check`、禁止删除与强推。
- 合并前：DoD 全部通过；单向门需 ADR 链接；`pull_request` 的 `check` 通过。

## 5. Definition of Done

- 新增或改变的行为有测试；测试不联网，使用夹具仓库与假 provider。
- 红绿证明：先写会失败的测试再实现；若测试在未改实现时已通过（链路已由既有切片接通），做变异验证——记录基线、断开通路确认变红、还原并重建确认变绿，结束时 `git diff` 无变异残留。
- `typecheck`、`lint`、`test`、`build` 通过；CI 全绿。
- 需求、ADR、术语、架构文档同步更新。
- 无密钥、无遥测、日志已脱敏。
- 本地验证过目标路径，不只是类型检查。

## 6. 测试与 CI

- 单元：Vitest；集成：临时 SQLite + 夹具 Git 仓 + 假模型与假 embedding；端到端：Playwright（Electron 与 MCP shim 链路）；宿主安装器：conformance 测试。
- 共享测试辅助放 `tests/support/`（临时目录、夹具 Git 仓、假 provider、runtime 描述读写、Electron 与 MCP 启动/结果解析）；新测试直接复用，不在测试文件内复制辅助。
- CI：GitHub Actions Windows；`pull_request` 与 `push`（仅 `main`）跑 typecheck、lint、test、build；合并前确认 PR 的 `pull_request` `check` 通过，合并后确认 `main` 的 `push` `check` 通过。
- 根 `pnpm test` 先构建，再单进程执行 `pnpm exec install-electron` 预置 Electron 二进制，最后运行 Vitest；Electron 首次 `require('electron')` 会惰性下载并解压，不要把这个下载留给并行测试 worker。
- 依赖方向门禁以 `.dependency-cruiser.mjs` 为源：每条 forbidden 规则必须在 `tests/fixtures/dependency-rules` 有违规夹具（测试会校验规则覆盖）；规则模式匹配模块名或已安装后的 `node_modules` 路径，不用 `^name` 锚定根路径；排除 `dist/out/coverage`。新增包、依赖或规则后跑 `pnpm lint` 与 `pnpm test`。
- Windows CI 环境：`windows-latest` 以管理员（RID 500）运行，SDDL 会把当前用户规范化成 `LA`，PowerShell `Get-Acl` 可能返回空。ACL 断言使用与实现同一套 Win32 API 并规范化 ACE；文件与命名管道 DACL 统一用 `SetKernelObjectSecurity` 收紧，不以 `icacls` 作为“仅当前用户”的保证。含 PowerShell 探针或进程启动的集成测试显式设置足够超时（如 30s）；`afterEach` 先兜底停止 core 再删除临时目录，避免 `EPERM` 掩盖主错误。
- 暂不设硬覆盖率门槛；新增行为必须带测试，覆盖率报告用于观察。

## 7. 文档纪律

- 范围以 [V1 需求基线](../requirements/v1.md) 为准；技术框架以 [架构总览](../architecture/overview.md) 为准；术语以 [GLOSSARY.md](../../GLOSSARY.md) 为准。
- 单向门决定落 `docs/adr/`；调研落 `docs/research/`，标注证据等级（A/B/C）。
- 文档只写终态事实，不写“已落地/后续切片”式流水账；目录与索引不承载状态。
- 文档中的命令、CI 作业、依赖规则与门禁范围以 `package.json`、`.github/workflows/`、`.dependency-cruiser.mjs` 等配置原文为准；修改配置时同步扫描引用它的文档。
- 发现文档与实现冲突，先修文档或标注冲突，不静默覆盖 ADR。

## 8. 许可与代码复用

- 产品许可未定前，只借鉴设计与机制，不复制任何第三方源码、注释、测试夹具或文档措辞。
- basic-memory 按 AGPL-3.0 处理；mem0 Apache-2.0、dsh-mnemon MIT 也需等许可决定后再评估小段复用，并保留声明与 NOTICE。
- 引用外部机制时在调研文档标注来源与证据等级。

## 9. 骨架期纪律

- 骨架期先立可强制约束：目录、包边界、契约、迁移器、进程与权限边界、测试夹具、CI。
- 骨架 spec 不塞业务用例；每个切片用一条红绿证明闭环。
- 业务功能（生成流水线、三件套模型、真实 embedding、宿主安装器、业务 UI）只在骨架验证后进入。

## 10. 安全

- 密钥只存系统钥匙串；不进日志、导出、备份、PR。
- 宿主配置文件可能包含用户明文密钥：安装器只读写自己的归属条目，原子写并保留其他条目，绝不整文件打印。
- 不修改用户源码；写操作只作用于知识包。

## 11. 合并后收尾

- 以 PR `state=MERGED` 与合并提交为准，不用本地 `git branch --merged` 或 `git diff` 推断；同步本地 `main` 到远端合并提交，删除已合并的本地分支、远端分支与陈旧远端跟踪引用。远端状态用 `gh api` 核对（确认 404 才删跟踪引用），不凭本地 `remotes/origin/*` 猜测。
- git 传输超时或重置时，先用 `gh api` 核对服务端事实；需要改远端引用时走 API，并在报告中说明本地主干是否已对齐。
- 为已关闭的关联 issue 补结果与验证评论；最后一个子切片合并后关闭父 spec（PR 写 `Closes #<父 spec>` 或合并后回扫关闭）。
- 停掉本次启动的进程与容器、清理本次测试临时目录；只清理本次任务产生的现场。
