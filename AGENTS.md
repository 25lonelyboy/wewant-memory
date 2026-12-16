# AGENTS

## 协作与文档

- 协作规范（提交、PR、DoD、单向门、许可口径）见 `docs/agents/collaboration.md`。
- 需求范围见 `docs/requirements/v1.md`；技术框架与目录见 `docs/architecture/overview.md`；术语见 `GLOSSARY.md`；决策见 `docs/adr/`。
- 宿主契约见 `docs/research/2026-12-13-host-contracts.md`。

## Agent skills

### Issue tracker

工单存放在 GitHub Issues（`25lonelyboy/wewant-memory`），所有操作使用 `gh` CLI。详见 `docs/agents/issue-tracker.md`。

### Triage labels

保留五类默认标签，标签字符串与角色同名：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。详见 `docs/agents/triage-labels.md`。

### Domain docs

单上下文布局：仓库根部 `GLOSSARY.md` + `docs/adr/`。详见 `docs/agents/domain.md`。
