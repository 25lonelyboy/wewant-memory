# 协作规范

适用于人类协作者与在仓库中工作的 Agent。工单操作见 [issue-tracker.md](./issue-tracker.md)，标签见 [triage-labels.md](./triage-labels.md)，术语见 [GLOSSARY.md](../../GLOSSARY.md)。

## 1. 工单优先

- 每个代码变更对应一个 GitHub issue；没有 issue 先建，或先与维护者确认。
- `ready-for-agent` 的 issue 必须写清：目标、验收标准、涉及的文件或包、明确的非目标。
- 用现有五类 triage 标签；父子关系与阻塞关系按 [issue-tracker.md](./issue-tracker.md) 处理。
- 关闭 issue 前先评论说明结果与验证方式。

## 2. 单向门与双向门

- 单向门：难回退、跨边界、影响数据结构、协议或权限的决定。先落 ADR，再实现；issue 与 PR 标注“单向门”。
- 双向门：可低成本回退的实现细节，直接做，不要求 ADR。
- 每批最多审 3 个单向门，避免一次决策过载。

## 3. 本地提交与推送

- Agent 只在用户明确要求时做本地提交；只暂存点名范围的路径，不把无关改动扫进来。
- Agent 绝不执行 push、开 PR、合并或改远端，除非用户明确授权。
- 推送代码变更走 feature 分支 + PR；`main` 始终保持可构建。
- 提交信息用 Conventional Commits：`type(scope): 中文摘要`。type 用 `feat/fix/docs/refactor/test/chore/perf/build/ci`；scope 用包名或 `docs`（如 `core/adapters/shared/app/mcp/agent-pack/docs`）。正文说明“为什么”。

## 4. PR

- PR 单位是可评审切片，可跨 issue；不要把每个小任务拆成单独 PR。
- PR 正文按模板：Why / What / How tested / Risk / 门类型（单向门或双向门）。
- 关联 issue；不含密钥与用户配置原文。
- 合并前：DoD 全部通过；单向门需 ADR 链接。

## 5. Definition of Done

- 新增或改变的行为有测试；测试不联网，使用夹具仓库与假 provider。
- `typecheck`、`lint`、`test`、`build` 通过；CI 全绿。
- 需求、ADR、术语、架构文档同步更新。
- 无密钥、无遥测、日志已脱敏。
- 本地验证过目标路径，不只是类型检查。

## 6. 测试与 CI

- 单元：Vitest；集成：临时 SQLite + 夹具 Git 仓 + 假模型与假 embedding；端到端：Playwright（Electron 与 MCP shim 链路）；宿主安装器：conformance 测试。
- CI：GitHub Actions Windows；PR 与 push 跑 typecheck、lint、test、build。
- 暂不设硬覆盖率门槛；新增行为必须带测试，覆盖率报告用于观察。

## 7. 文档纪律

- 范围以 [V1 需求基线](../requirements/v1.md) 为准；技术框架以 [架构总览](../architecture/overview.md) 为准；术语以 [GLOSSARY.md](../../GLOSSARY.md) 为准。
- 单向门决定落 `docs/adr/`；调研落 `docs/research/`，标注证据等级（A/B/C）。
- 文档只写终态事实，不写“已落地/后续切片”式流水账；目录与索引不承载状态。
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
