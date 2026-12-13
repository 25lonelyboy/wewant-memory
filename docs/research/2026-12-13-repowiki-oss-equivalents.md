# RepoWiki 开源等价物调研（前提校验）

> 存放位置说明：本文是本次新约定的调研文档目录 `docs/research/` 下的第一篇；此前仓库只有 `docs/agents/`（工单与 triage 约定）与 `docs/adr/`（域决策）两类文档。
>
> 调研日期：**2026-12-13**。所有 stars / pushed_at / release / license 数据均在这一天通过 `gh api`（GitHub REST API）与 PyPI、官方文档页面取得。

## 1. 问题、方法、证据等级

**问题**：开源世界（含闭源产品的开源复刻）里，是否存在与 Qoder RepoWiki 的 7 项能力集合足够接近、可直接 fork 或作为组件嵌入的项目；若没有，最接近的是谁、差多远。

**被对码的 7 项能力**（下文简称 C1–C7）：

- C1 产物三件套：Wiki 页面 / 知识卡片 cards / Digest（commit 变更摘要），可导出为仓库内 markdown
- C2 流水线：全量（overview → catalogue 规划 → catalogue → 逐页）与增量（commit 分析 → 受影响页面 → 更新），带检查点、断点恢复、租约
- C3 存储：SQLite 分域、不可变快照、branch×locale 分区、分支间 reuse/fork
- C4 消费面：MCP 读写工具、宿主钩子注入、@mention、语义搜索
- C5 本地优先：文件为真相、索引可重建、BYO LLM/embedding
- C6 团队协作：从远端 pull/publish 团队知识
- C7 多 Agent 兼容，不绑定单一 IDE

**方法**：

1. `gh search repos` / `gh search repos --topic` 扩展候选（`deepwiki`、`deepwiki-alternative`、`repowiki`、`repo-wiki`）。
2. 每个候选先 `gh api repos/<owner>/<repo>` 确认存在（404 即剔除），再取 README 原文、`git/trees/HEAD?recursive=1` 目录、关键源文件原文、`/license` 原文、contributors 与近 90 天 commit 数。
3. 官方文档用 WebFetch（PyPI 项目页、aider 官方 docs）。
4. 不使用博客、聚合榜单、二手评测作为事实来源。

**证据等级**：

- **A**：仓库源码 / API 字段 / LICENSE 原文（可追溯到文件路径或 JSON 字段）
- **B**：项目 README 或官方文档原文（作者自述，未逐行核对代码）
- **C**：未找到一手来源，或无法验证（单列于第 5 节）

## 2. 汇总表

| 候选 | 仓库 / 官网 | 许可 | stars | 最近推送 | 产物形态 | 增量化 | MCP/API 消费面 | 本地优先 / BYO | 一句话结论 |
|---|---|---|---|---|---|---|---|---|---|
| RepoWiki (he-yufeng) | github.com/he-yufeng/RepoWiki · pypi.org/project/repowiki | MIT | 322 | 2026-12-10 (v0.22.0) | wiki + 卡片页 + 符号/测试索引；md/json/html 导出 | 有（按页面输入 hash，非 commit-diff） | REST（FastAPI）+ CLI JSON，无 MCP | 是 / 是（litellm） | 产物与形态最接近 Python 侧的「可嵌入底座」 |
| Terrain（Litho 后继） | github.com/sopaco/terrain | MIT | 294 | 2026-11-22 (0.9.7-sp2) | `human/` C4 文档 + `agent/context.md` + repomix 包 + `knowledge/` 术语 | 有（git diff baseline→HEAD，失败回退全量） | `terrain tools` JSON + ACP，无 MCP | 强 / 是 | 「本地优先 + 多 Agent 契约 + 增量」最接近，desktop 形态同构 |
| OpenDeepWiki | github.com/AIDotNet/OpenDeepWiki · opendeep.wiki | MIT | 3696 | 2026-12-04 (v2.0.6) | 目录式 wiki + 多语言翻译 + 思维导图 | 有（commit diff → 受影响章节） | 仓库级 MCP（/api/mcp/{owner}/{repo}）+ chat | 否（服务端）/ 是 | 流水线与 MCP 结构最完整，但是 .NET 服务端产品 |
| deepwiki-open | github.com/AsyncFuncAI/deepwiki-open | MIT | 18597 | 2026-11-26 | wiki + codemap，`/export/wiki` | 无（整库缓存重生成） | REST + RAG 聊天，无 MCP | 中（Docker）/ 是 | 影响力最大，但工程化能力最弱 |
| dsh-repowiki | github.com/Yocaihua8/dsh-repowiki | MIT | 0 | 2026-12-03 | wiki + 带证据核验的知识卡片 + 导出 `.dsh/repowiki/<lang>/` | 有（HEAD 轮询 + 检查点续跑） | 宿主工具 + `systemPrompt.context` 注入，无 MCP | 是 / 是 | 七项能力逐条最像 Qoder，但只有 4 个 commit |
| code-graph-rag | github.com/vitali87/code-graph-rag | MIT | 5478 | 2026-12-13 | 无 wiki；图谱 RAG 查询/编辑 | 不适用 | MCP server + SQLite 图 | 是 / 是 | 只能当「图谱 + 查询」组件 |
| repomix | github.com/yamadashy/repomix | MIT | 29866 | 2026-12-13 | 仓库打包成单文件，无 wiki | 不适用 | MCP server | 是 / 是 | 上下文打包组件，Terrain 已在用 |
| aider repo map | github.com/Aider-AI/aider | Apache-2.0 | 50458 | 2026-05-22 | 临时 prompt 上下文，无持久产物 | 不适用 | 无 | 是 / 是 | 只提供「排序后的仓库地图」思路 |
| deepwiki-skill | github.com/natsu1211/deepwiki-skill | MIT | 48 | 2026-06-24 | agent skill 产出 md wiki（行号引用） | CI 里做增量 | 无（skill 本身） | 是 / 是 | 「agent-native 生成」范式，无存储层 |
| grok-wiki | github.com/AsyncFuncAI/grok-wiki | **无 LICENSE** | 72 | 2026-08-18 | deepwiki-open 2.0 桌面版发布仓 | 未知 | 未知 | 未知 | 无许可 = 不可 fork，仅作功能参照 |
| CognitionAI DeepWiki | github.com/CognitionAI/deepwiki · deepwiki.com | **无 LICENSE** | 109 | 2025-05-22 | 闭源 SaaS | 未知 | deepwiki.com 提供 MCP | 否 | 闭源，仓库仅 12 KB，非代码 |

## 3. 逐候选分析

### 3.1 he-yufeng/RepoWiki（最接近的「可 fork 底座」）

一手依据：

- `README.md`「Why RepoWiki?」对比表：Local repos / CLI / Markdown·JSON·HTML 导出；`Dependencies：Python + SQLite`（B）。
- `src/repowiki/core/state.py`：`STATE_FILENAME = ".repowiki-state.json"`，`pages` 字典记录每页的生成输入 → **增量的粒度是「页面 × 输入」而非 commit**（A）。
- `src/repowiki/core/cache.py` + README：`~/.repowiki/cache.db` 按内容 hash 缓存 LLM 结果（B/A）。
- 目录树含 `export/markdown.py`、`export/json_export.py`、`export/html.py`、`server/routers/{chat,insights,scan,wiki}.py`（A）。
- 无任何 `mcp` 路径（`git/trees` 全量过滤为空）；无 `checkpoint`/`lease`/`resume`（A）。
- PyPI `repowiki 0.22.0` 发布于 2026-12-10，MIT，Development Status 3 - Alpha，1 位维护者（A，pypi.org）。
- 维护度：contributors = **1**，近 90 天 commit **77**（极度活跃的单人项目）。

对码：

| C1 | C2 | C3 | C4 | C5 | C6 | C7 |
|---|---|---|---|---|---|---|
| wiki ✅ / cards ⚠️（只有一页「卡片汇总」，不是可编辑实体）/ digest ❌ | 全量四遍 ✅ / 增量 ⚠️（输入 hash，非 commit 语义）/ 检查点 ❌ | SQLite 缓存 ✅ / 快照 ❌ / branch×locale ❌（只有 locale）/ reuse ❌ | REST+CLI ✅ / MCP ❌ / 注入 ❌ / 语义搜索 ⚠️（TF-IDF） | ✅ 强 | ❌ | ⚠️（CLI JSON 可被任意 agent 调，非 agent 原生） |

缺的核心：MCP 读写面、可编辑卡片、Digest、分支维度分区与复用、宿主注入。

### 3.2 sopaco/terrain（最接近「桌面 + 本地优先 + 多 Agent」）

一手依据：

- `README.md` 两张路径表：`human/`（人读 C4 文档）与 `agent/context.md`（≤14 KiB），`.terrain/agent/repomix.md` 为按需 grep 的源码包（B）。
- `crates/terrain-core/src/assets/incremental.rs` 文件头注释：`Incremental knowledge refresh — plan an update from git diff instead of regenerating`，且「baseline 缺失 / 非 git / 变更过多 → `KnowledgeUpdateMode::Full`」保守回退（A）。
- README「Incremental / Freshness-scored / One contract for every agent（Claude Code、Codex、OpenCode、Cursor 读同一层，通过 `terrain tools`）/ Native Rust core 单二进制、无数据库」（B）。
- 目录树中 `mcp` 命中为 0，只有 `crates/terrain-agent/src/acp.rs`（ACP 子进程）（A）。
- deepwiki-rs README 顶部横幅：Litho 已演进为 Terrain，`deepwiki-rs` 保留为「fast, focused C4 doc generator」（B）。
- 维护度：contributors = **2**，近 90 天 commit **58**，MIT，桌面安装包仅 macOS arm64 / Windows x64，未签名（B）。

对码：

| C1 | C2 | C3 | C4 | C5 | C6 | C7 |
|---|---|---|---|---|---|---|
| wiki ✅（固定六篇 C4，非 LLM 规划目录）/ cards ⚠️（`knowledge/` 术语表）/ digest ❌ | 全量 ✅（非 catalogue 规划）/ 增量 ✅（git diff）/ 检查点 ✅（`.litho-agent/` 研究检查点） | 文件即真相 ✅ / 快照 ❌ / branch ✅（随 git 分支走）/ reuse ❌ | `tools` JSON ✅ / MCP ❌ / 注入 ✅（写 AGENTS.md、装 Skills）/ 搜索 ⚠️（全文） | ✅ 最强（离线无 LLM 也能跑） | ⚠️（git 即传输，无 pull/publish 服务） | ✅ 强 |

缺的核心：MCP、目录规划的 catalogue 阶段、卡片作为结构化实体、Digest、跨分支 reuse/fork。

### 3.3 AIDotNet/OpenDeepWiki（流水线与 MCP 结构最完整）

一手依据：

- `README.md`：后端 ASP.NET Core / .NET 10，前端 Next.js 16，`Database: SQLite or PostgreSQL`，「incremental update pipeline」，`/api/mcp`、`/api/mcp/{owner}/{repo}`（B）。
- `docs/content/docs/advanced/incremental-updates.mdx`：Worker 轮询 → 检查分支新提交 → 写 `IncrementalUpdateTask(PreviousCommit → TargetCommit)` → 「分析提交差异 → 定位受影响文档 → 仅重新生成受影响章节 + 增量翻译」（B，与 C2 增量的语义几乎逐句对应）。
- 迁移文件 `src/EFCore/OpenDeepWiki.Postgresql/Migrations/20260704090000_AddBranchGenerationTasks.cs`：`RepositoryBranches` 上增加 `GenerationStatus`、`LastGenerationStartedAt/CompletedAt/Error`、`RepositoryProcessingLogs.BranchId`（A）→ 按 branch 分区并记录生成状态。
- `WIKI_LANGUAGES=en,zh,zh-tw,ja,...`（B）→ locale 维度。
- 维护度：contributors = **43**，近 90 天 commit **25**，MIT，最新 release v2.0.6（2026-09-08）（A）。

对码：C1 wiki ✅ / cards ❌ / digest ❌；C2 全量 ✅ 增量 ✅ 检查点 ⚠️（任务表+锁，非阶段检查点）；C3 SQLite|PG ✅ + branch×locale ✅ / 不可变快照 ❌ / reuse-fork ❌；C4 MCP ✅（仓库级）+ chat + API / 注入 ❌ / 语义搜索 ⚠️；C5 ❌（服务端为真相，未见导出回仓库文件）；C6 ✅（多用户/角色/API Key/GitHub App，服务端即发布模型）；C7 ✅（MCP 客户端通吃）。

缺的核心：不是桌面/本地优先产品；产物不落回仓库 markdown；无卡片、无 Digest。

### 3.4 AsyncFuncAI/deepwiki-open（影响力最大、工程能力最弱）

一手依据：`api/routers/wiki.py` 有 `POST /export/wiki`、`GET/DELETE /api/wiki_cache`（按 `owner/repo/repo_type/language` 缓存）（A）；全仓 269 个文件，无 `mcp`、无 `sqlite`、无 `state/checkpoint`（A）；README 极简，2.0 已转向闭源桌面版 grok-wiki（B）。维护度：contributors **72**、近 90 天 commit **17**（放缓）。

对码：C1 wiki ✅ / cards ❌ / digest ❌；C2 全量 ✅ 增量 ❌ 检查点 ❌；C3 文件缓存（`~/.adalflow`）⚠️ / branch ❌；C4 REST+RAG ✅ / MCP ❌；C5 中；C6 ❌；C7 ⚠️。结论：只适合当 UI/交互与 prompt 组织参考。

### 3.5 Yocaihua8/dsh-repowiki（功能逐条最像，但不可依赖）

一手依据（README 原文，B；仓库结构为 A）：

- 「多视角阅读路线」「源码依据与独立核验」「知识卡片与会话自动引用：新项目默认在宿主主会话按需注入最多 4 张相关卡片（≤6000 字符）」「后台执行与断点恢复」「Git 增量更新与安全导出」（B）。
- 检查点分片：`checkpoint.json`（≤8 MiB）/ `evidence.json`（≤16 MiB）/ `receipts.json` / `snapshot.json.gz`；导出目录 `<项目>/.dsh/repowiki/<zh|en>/`，冲突检测拒绝覆盖人工修改（B）。
- 增量：Host 每 60 秒检查 HEAD，合并排队提交，只重规划受影响页面；**切换分支会暂停自动更新并需完整重生成**（即无 branch reuse/fork）（B）。
- 会话工具 `repowiki_generate/status/list/read` + `systemPrompt.context`、`agent/pre-step` 注入（B）→ 等价于 C4 的「宿主钩子注入」，但走宿主私有 RPC，不是 MCP。
- 规模与维护：created 2026-11-17，**全仓 4 个 commit**，111 个文件，stars/forks/watchers 均 0，单人（A）。

对码：C1 wiki ✅ cards ✅（唯一真正把 cards 做成独立、带核验的实体）digest ❌；C2 ✅（catalogue → 逐页 → 核验 + 检查点 + 续跑）；C3 快照 ✅（revisions/ + snapshot.gz）/ branch ❌ / locale ✅(zh|en)；C4 注入 ✅ / MCP ❌ / @mention ❌ / 搜索 ⚠️；C5 ✅；C6 ❌；C7 ❌（绑死 DSH 宿主）。

判断：**它是目前最贴近 Qoder RepoWiki 的一份公开实现蓝本**，但 4 个 commit、0 star 的事实使它不能成为 fork 基座；价值在于可以读代码、对照字段与阶段划分。

### 3.6 只提供「组件」的项目

- **vitali87/code-graph-rag**：`README` 明确图谱默认落在嵌入 SQLite（`~/.cgr/graph.sqlite`），有 MCP server（`docs/guide/mcp-server.md`），可查询/编辑代码图谱；**不产出 wiki/卡片/摘要**（A/B）。适合做 C3 图谱与 C4 查询面参考。
- **yamadashy/repomix**：`src/mcp/mcpServer.ts` 存在，仓库打包成单文件；无任何持久知识产物（A）。Terrain 正是把它当「Micro 层」组件用（B）。
- **mufeedvh/code2prompt**：Rust CLI，打包为单 prompt，无 MCP、无持久产物（A，仓库元数据）。
- **Aider-AI/aider repo map**：官方 docs 原文——repo map 每次随请求发给 LLM，用「file 为节点、依赖为边」的图排序在 token 预算内取最重要片段；**不落盘、不产出文档**（B）。只值得借「静态图 + 排序 + 预算裁切」的做法。
- **natsu1211/deepwiki-skill**：MIT，跨 harness 的 agent skill，产出带行号证据的 md wiki，CI 里做增量；没有 SQLite/索引/MCP（B）。
- **Sourcegraph**：`gh api repos/sourcegraph/sourcegraph` 返回 **404**；唯一公开完整快照 `sourcegraph/sourcegraph-public-snapshot` 已于 2024-09-02 归档（A）。Cody 与代码搜索主体已闭源，不构成可 fork 候选。

## 4. 结论：build / fork / embed

**总体判断**：没有任何一个项目达到「70–80% 且可直接 fork」的门槛。最接近的两条线各有硬缺口，合起来才覆盖 Qoder 能力集的一半多一点：

- **线 A（产物与本地优先，Python 生态）**：`he-yufeng/RepoWiki`。它已经有了「把仓库编译成可提交的 markdown + SQLite 缓存 + 增量 + BYO LLM + CLI/HTTP 双面」。但它是单人 Alpha 项目（1 位贡献者、v0.22.0），缺 MCP 写入面、可编辑卡片、Digest、分支分区与 reuse/fork、宿主注入。
- **线 B（桌面形态与多 Agent 契约，Rust 生态）**：`sopaco/terrain`。它已经有了「in-repo 知识资产 + git diff 增量 + freshness + 一份给所有 agent 的契约 + 桌面/CLI 双入口」。但它没有 MCP（走 ACP + `terrain tools` JSON）、没有 catalogue 规划的目录、没有结构化卡片实体、没有 Digest、没有快照与跨分支复用。
- **线 C（流水线参照，非可嵌入）**：`AIDotNet/OpenDeepWiki` 的增量语义（`PreviousCommit → TargetCommit` → 受影响章节）与仓库级 MCP 端点设计，是 C2/C4 最好的「结构说明书」，但 .NET + Next.js + 服务端形态意味着嵌入成本高，且产物不落回仓库。

**三条可选项与各自前提**（不替用户做决定）：

1. **fork**：唯一现实候选是 `he-yufeng/RepoWiki`（Python、MIT、可 pip 装、结构清晰）。前提是接受「1 位维护者的 Alpha 项目」的维护风险，并自行补齐 MCP 层、卡片实体化、Digest、分支分区；收益是省掉「扫描 + 静态图 + 分页 LLM 生成 + 导出」这一整段最容易写错的部分，且这些代码读起来成本低（文件不多、模块边界清楚）。
2. **embed（组合）**：以自研薄壳为主体，把 `repomix`（打包）、`code-graph-rag`（SQLite 图谱 + MCP 检索）、`RepoWiki` 的 export/state 模块或 `terrain` 的 incremental 规划思路当组件。前提是接受「多语言/多进程拼接」，且要自己定义知识模型。适合把「持久知识」当产品核心、不愿被上游 roadmap 绑定的情况。
3. **build（从零/参照重写）**：若目标明确是「Wiki + 卡片 + Digest 三产物 + 分支×locale 分区 + 快照与复用」这一整套，现有项目没有一家同时具备，从零仍成立；此时最值得做的是**把 dsh-repowiki 与 terrain 的代码当设计蓝本精读**（阶段划分、检查点分片、核验策略、导出冲突检测），而不是把它们的代码搬过来。

**最接近的排名**（按「七项能力逐条命中数 × 可嵌入性」）：

1. `sopaco/terrain` —— C5、C7 最强，C2 增量语义正确，桌面形态同构；缺 C4 的 MCP 与 C1 的 cards/digest。
2. `he-yufeng/RepoWiki` —— C1 的 wiki、C2 的增量、C3 的 SQLite、C5 都在，工程门槛最低；缺 MCP、cards、digest。
3. `AIDotNet/OpenDeepWiki` —— C2、C3(branch×locale)、C4(MCP) 最完整，但形态是服务端，不可嵌入桌面。

**明确的不确定项**（影响上面的权重）：见第 5 节。

## 5. 不确定 / 未能验证

1. **grok-wiki（AsyncFuncAI/grok-wiki）**：72 stars、8.9 MB、无 LICENSE、`language: null`，疑似只发排版好的桌面安装产物。`gh api` 只看到仓库元数据，未确认其能力集合与是否闭源；因无许可，任何 fork 假设都不成立，本次不计入候选。
2. **CognitionAI/deepwiki**：仓库仅 12 KB、无许可、最后推送 2025-05-22，只能判定为「产品落地页仓库」，闭源产品的功能细节未验证（deepwiki.com 的 MCP 能力未逐一核对）。
3. **OpenDeepWiki 是否能把产物导出回仓库文件**：README 与 `docs/` 目录结构未提及该能力，但未逐行核对全部 service 代码，此项标记为「未验证」而非「确认缺失」。
4. **C6（团队 pull/publish）**：所有候选都没有「从远端知识库拉取并合并团队知识」的显式机制；OpenDeepWiki 是多用户服务端（共享即发布），Terrain 以 git 为传输。是否存在其它项目实现该能力，本轮未穷尽。
5. **Digest（commit 变更摘要）**：本轮未找到任何一个把「commit 级变更摘要」作为一等产物的开源项目；最接近的是 Terrain 的 git diff 增量规划与 RepoWiki 的 `diff` 评审排序，两者都不产出摘要文档。检索到的最接近通用工具是 `orhun/git-cliff`（Apache-2.0、12,472 stars），但它是传统 changelog 生成器，不做代码语义摘要。
6. **「卡片」这一形态**：全库仅 `dsh-repowiki` 与 `he-yufeng/RepoWiki` 出现（前者为独立实体 + 核验，后者为一页汇总）。是否存在其它以「knowledge card / flashcard」为载体的仓库级知识项目，本轮未穷尽（topic `repowiki` 下另一个 `myYangyunfan/dsh_cardian` 为 Obsidian vault 插件，2 stars，未深查）。
7. **网络受限条目**：无。本轮所有 `gh api` 与 WebFetch 请求均成功；`sourcegraph/sourcegraph` 的 404 是仓库本身不可访问（已归档快照），不是网络问题。
