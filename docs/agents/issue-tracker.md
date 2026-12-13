# Issue tracker：GitHub

本仓库的 issue 与 spec 都存放在 GitHub Issues，所有操作使用 `gh` CLI。

## 约定

- **新建 issue**：`gh issue create --title "..." --body "..."`。多行正文用 heredoc。
- **读取 issue**：`gh issue view <number> --json number,title,body,labels,comments`。
- **列出 issue**：`gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`，配合 `--label` 与 `--state` 过滤。
- **把 issue 挂成父 issue 的子 issue**：`gh issue create --parent <parent> ...`，或事后 `gh issue edit <parent> --add-sub-issue <child>`（gh 2.94+）。旧版 gh：`gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>`（用数据库 id，见下文"阻塞"）。不支持子 issue 时，在子 issue 正文顶部写 `Part of #<parent>`。
- **阻塞**：使用 GitHub 原生的 issue dependencies，这是唯一可在 UI 中直接看到的形式。添加边：`gh issue create --blocked-by <n>,<n> ...` 或 `gh issue edit <child> --add-blocked-by <blocker>`（gh 2.94+）。旧版 gh：`gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`，其中 `<blocker-db-id>` 是阻塞者的数字数据库 id（`gh api repos/<owner>/<repo>/issues/<n> --jq .id`，不是 `#number`，也不是 `node_id`）。依赖功能不可用时，退化为在子 issue 正文顶部写 `Blocked by: #<n>, #<n>`。所有阻塞者都关闭，issue 才算解除阻塞。
- **统计未关闭的阻塞者**：`gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by`（只算未关闭的，0 表示可开工）。`gh issue view <n> --json blockedBy` 会把已关闭的也列出来，需要过滤：`--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`。
- **评论 issue**：`gh issue comment <number> --body "..."`。
- **加/去标签**：`gh issue edit <number> --add-label "..."` / `--remove-label "..."`。
- **关闭**：先用 `gh issue comment <number> --body "..."` 写明原因，再 `gh issue close <number>`。对已关闭的 issue 执行 `gh issue close --comment` 会丢弃评论但仍返回 0。

仓库从 `git remote -v` 推断；在克隆目录内运行 `gh` 时会自动识别。

只往用户自己的仓库提 issue，绝不提给 `mattpocock/skills`（这些技能的来源仓库），除非用户拥有它。在 fork 中 `gh` 可能默认指向上游父仓库，因此每次会话的第一次 `gh issue create` 之前，先用 `gh repo view --json nameWithOwner` 确认目标仓库，若不是用户自己的仓库则与用户确认。

## 把 PR 当作 triage 入口

**PRs as a request surface: no.**（若本仓库把外部 PR 视为功能请求，改为 yes；`/triage` 会读取该标志。）

设为 yes 时，PR 走与 issue 相同的标签与状态机，命令用对应的 `gh pr` 版本：

- **读取 PR**：`gh pr view <number>`，然后 `gh pr view <number> --comments`（非 TTY 下 `--comments` 只打印评论，不打印正文），diff 用 `gh pr diff <number>`。
- **列出待 triage 的外部 PR**：`gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`。
- **评论 / 打标签 / 关闭**：`gh pr comment`、`gh pr edit --add-label` / `--remove-label`、`gh pr close`。

GitHub 的 issue 与 PR 共用同一编号空间，裸写 `#42` 可能是两者之一：先用 `gh pr view 42` 解析，失败再退回 `gh issue view 42`。

## 当技能要求"发布到 issue tracker"

新建一个 GitHub issue。

## 当技能要求"获取相关工单"

按上文"读取 issue"处理。

## Wayfinding 操作

供 `/wayfinder` 使用。**地图**是一个 issue，**子 issue** 是它的决策工单。

- **地图**：单个 issue，标签 `wayfinder:map`，正文承载 Notes / Decisions-so-far / 雾区（fog）。`gh issue create --label wayfinder:map`。
- **子工单**：以 GitHub 子 issue 的形式关联到地图（见上文"把 issue 挂成父 issue 的子 issue"）。子 issue 不可用时，把子工单加入地图正文的任务列表，并在子工单正文顶部写 `Part of #<map>`。标签用 `wayfinder:<type>`（`research` / `prototype` / `grilling` / `task`）。被认领的工单分配给负责推进的开发者。
- **阻塞**：见"约定"中的"阻塞"。
- **前沿查询**：列出地图的所有未关闭子 issue（`gh issue list --state open`，限定为地图的子 issue / 任务列表），剔除存在未关闭阻塞者（见"统计未关闭的阻塞者"，或正文里有 `Blocked by` 指向未关闭 issue）或已有 assignee 的工单；按地图中的顺序取第一个。
- **认领**：`gh issue edit <n> --add-assignee @me`，这是会话的第一次写操作。
- **解决**：`gh issue comment <n> --body "<答案>"`，再 `gh issue close <n>`，最后把一条上下文指针（要点 + 链接）追加到地图的 Decisions-so-far。
