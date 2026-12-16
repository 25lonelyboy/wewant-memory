# AGENTS

## 协作与文档

- 工程协作与门禁见 `docs/agents/collaboration.md`：工单、分支与提交、PR 模板、DoD、红绿证明、测试/CI 与合并后收尾。
- 改动跨包、进程、IPC、权限或数据边界前，先读 `docs/adr/` 与 `docs/architecture/overview.md`；需求范围见 `docs/requirements/v1.md`，术语见 `GLOSSARY.md`。
- 宿主契约见 `docs/research/2026-12-13-host-contracts.md`。

## Agent skills

### Issue tracker

工单存放在 GitHub Issues（`25lonelyboy/wewant-memory`），所有操作使用 `gh` CLI。详见 `docs/agents/issue-tracker.md`。

### Triage labels

保留五类默认标签，标签字符串与角色同名：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。详见 `docs/agents/triage-labels.md`。

### Domain docs

单上下文布局：仓库根部 `GLOSSARY.md` + `docs/adr/`。详见 `docs/agents/domain.md`。
