# 宿主契约探查：Claude Code 与 Qoder CN Desktop

> 探查日期：2026-12-13。方法：只读检查本机配置文件与安装包内文档；未修改任何文件、未运行宿主、未联网。
> 证据等级：A = 文件原文或行号；B = 随包文档或官方文档自述；C = 推断或未验证。

## 1. 结论

- 两个宿主都支持用户级 MCP、`SessionStart` / `SubagentStart` / `Stop` 事件与用户级 Skills。
- Qoder 的 MCP 配置位置与 schema、hooks 事件与注入格式有随包文档与本地实例（A/B）；用户级 hooks 是否被 Desktop 实际拾取、stdio 的 `type` 字段未实测（C）。
- 两个宿主的配置文件都可能包含用户明文密钥；安装器只读写归属条目，原子写、不整文件输出、不覆盖他人条目。

## 2. Qoder CN Desktop 0.6.6

### 2.1 MCP（A/B）

- 用户级：`%USERPROFILE%\.qoder-cn\settings.json` 的 `mcpServers.<name>`，字段 `command`、`args[]`、`env{}`、`url`、`headers{}`、`disabled`；`command` 与 `url` 二选一；`cwd` 须绝对路径；`timeout` 单位为毫秒（小于 1000 忽略）。本机已有 `basic-memory`、`playwright`、`github` 条目（A）。
- 另有 `%USERPROFILE%\.qoder-cn\mcp.json`（A）。
- 项目级：`<项目>\.mcp.json`（SDK 解析，回退 `mcp.json`），项目配置目录 `.qoder`；设置键 `enableAllProjectMcpServers`、`allowedMcpServers`（A/B）。
- 插件级扩展键：`env_vars[]`、`qoderAuthState`、`startup`、`alwaysAllow[]`、`toolOverrides`、`timeout`（A）。

### 2.2 Hooks（A/B）

- 随包文档 `qoder-cn-agent-sdk` 内的 `qoder/hook-config/SKILL.md` 给出 schema：`hooks.<Event>[] → {matcher, hooks[], async, sequential}`；handler 支持 `{type: command|http|prompt|agent, command, args[], timeout(秒), if, name, statusMessage, async, asyncRewake}`（A）。
- 事件包含 `SessionStart`、`SubagentStart`、`SubagentStop`、`Stop`、`SessionEnd`、`UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`QueryEnd`、`PreCompact`、`PostCompact`、`TeammateIdle`（A）。
- stdin 为 JSON 事件载荷（`session_id`、`cwd`、`hook_event_name` 等）；stdout JSON 通过 `hookSpecificOutput.additionalContext` 注入，纯 stdout 也可注入；exit 2 阻断，stderr 为原因（A）。
- 配置位置：用户 `~/.qoder-cn/settings.json`、项目 `<proj>/.qoder/settings.json`、本地 `.qoder/settings.local.json`；插件 hooks 在 `<plugin>/hooks/hooks.json`（B）。
- 不确定：当前用户 `settings.json` 无 `hooks` 键，Desktop 是否直接拾取用户级 hooks 未实测（C）；Desktop Hooks 页面的写入位置未知（C）。

### 2.3 Skills（A）

- 用户级 `~/.qoder-cn/skills/<name>/SKILL.md`，YAML frontmatter（`name`、`description`、`argument-hint`）；本机已有 `playwright-mcp-setup`。
- `settings.json` 支持 `skillOverrides`；插件技能在 `<plugin>/skills/`。

## 3. Claude Code（v2.1.191）

### 3.1 MCP（A）

- 用户级：`%USERPROFILE%\.claude.json` 的 `mcpServers`，已见 `"type":"stdio"`；项目级 `.mcp.json`。

### 3.2 Hooks（A）

- 用户级：`~/.claude/settings.json` 的 `hooks` 键；项目级 `.claude/settings.json`、`.claude/settings.local.json`。
- 插件 hooks 格式：`{hooks:{SessionStart:[{matcher:"startup|clear|compact", hooks:[{type:"command", command, async}]}]}}`；支持 `${CLAUDE_PLUGIN_ROOT}`。本机用户级 hooks 当前为空。

### 3.3 Skills（A）

- 用户级 `~/.claude/skills/`（当前为空）；插件技能在 `<plugin>/skills/<name>/SKILL.md`。

## 4. 仍待验证（C）

1. Qoder Desktop 是否拾取用户级 `settings.json` 中的 hooks；Desktop Hooks 页面的写入位置。
2. Qoder 的 stdio MCP 是否需要 `type` 字段（Claude 已见 `"type":"stdio"`）。
3. Claude Code `SessionStart` / `SubagentStart` / `Stop` 的 stdout 注入格式实测（当前只核实了 hooks 配置格式）。
4. `Stop` 事件的触发时机、异步与 timeout 行为、失败语义，需在真实会话中测。
5. `.qoder-app-status.json` 报 0.6.9 而本机仅安装 0.6.6，原因不明。

## 5. 对实现的约束

- 宿主适配器至少两套：配置路径、timeout 单位（Qoder MCP 毫秒、hooks 秒）、stdio 字段、注入格式均不同。
- 安装器需归属标记、原子写、幂等、外科式卸载；保留用户条目；不得整文件打日志；配置文件含明文密钥。
- 骨架期的安装端到端验证完成前，不把“Qoder 用户级 hooks 可拾取”当成事实；降级路径保留。
