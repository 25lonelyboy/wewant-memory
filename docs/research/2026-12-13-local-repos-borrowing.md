# 本地三仓可借鉴机制调研（basic-memory / mem0 / dsh-mnemon）

> 存放位置说明：本文与 `2026-12-13-repowiki-oss-equivalents.md` 同处 `docs/research/`，命名与引用约定沿用前篇：断言后标注「本地路径:行号」，并按证据等级区分。三份 ADR 与 V1 需求为本文的对照基线。
>
> 调研日期：**2026-12-13**。方法：只读本地克隆的源码、`AGENTS.md`、`README`、`docs/`；未运行任何构建或测试；未引用博客与二手文章。

## 1. 问题、范围、方法与证据等级

**问题**：这三个仓库里哪些机制值得 wewant-memory V1 **借鉴设计**或**复用代码**，代价与许可约束是什么。

**范围**：`D:\WorkSpace\AI\agent-memories\{basic-memory,mem0,dsh-mnemon}`（只读）。V1 相关决策：ADR-0001 应用私有库为唯一真相源、ADR-0002 写即发布 + 双基线、ADR-0003 检测自动/执行手动。

**证据等级**：

- **A**：源码、配置、LICENSE 原文（可追溯到文件与行号）。
- **B**：README / 官方文档自述（未逐行核对代码）。
- **C**：无一手来源或无法验证（汇总于第 8 节）。

**先给结论**：三者都**没有**「把仓库编译成 Wiki」的生成流水线，因此 V1 的生成流水线仍要另找底座（前篇的 RepoWiki/Terrain 方向）。这三仓的价值集中在三处：basic-memory 的**「库为权威、文件为物化投影」一致性协议**与**宿主集成安装器**；mem0 的**provider 抽象**与**多宿主插件生成/一致性校验**；dsh-mnemon 的**不可变 View + 世代租约 + 预算**。

## 2. basic-memory（AGPL-3.0，Python）

### 2.1 关键机制事实

**a. 真相源与派生索引：它其实有两条相反方向的写路径**

- 产品叙述是「文件为真相」（`README.md:506`、`docs/NOTE-FORMAT.md:3`），但 `docs/DOMAIN_MODEL.md:197`「Source Of Truth And Authority」明确分两段：`202` 本地文件优先流（文件是权威，图/搜索从落盘字节重建）；`208` **DB 优先/云风格流**——服务先产出 markdown 并写入 `NoteContent`，**在物化完成前该行是操作权威**，随后 worker 把同样字节写盘并记 file version/checksum，再发布图与搜索状态（A）。
- `AGENTS.md:152-176`「Consistency Model」把 canonical 定义为「磁盘字节 **和** accepted `note_content`」，把 entity 元数据、图行、搜索行、物化状态归为 derived，允许最终一致，并明确「deadlocks are always worse than temporary staleness」、禁止给派生路径加 `FOR UPDATE`（A）。
- 表结构：`note_content(entity_id PK, markdown_content, db_version, db_checksum, file_version, file_checksum, file_write_status, last_source, …)`，状态机 `pending|writing|synced|failed|external_change_detected`（`src/basic_memory/models/knowledge.py:242-300`；迁移 `alembic/versions/l5g6h7i8j9k0_add_note_content_table.py:28-58`）（A）。

**b. 三类并发保护（问题 → 机制）**

| 机制 | 实现 | 解决什么 |
|---|---|---|
| db_version CAS | `repository/note_content_repository.py:244-282`：`UPDATE … WHERE db_version = v-1` + `rowcount==0` 抛 `NoteContentVersionConflict`（:17-25，调用方转 409） | 两个写入者同版本竞争，后者被拒而不是静默覆盖 |
| 良性 CAS | `:312-349` `update_state_fields(expected_db_version=…)` 丢竞争返回 `None`（非报错），由下一次 reconcile 收敛 | 物化/校对滞后时的可自愈漂移 |
| generation fence | `repository/relation_repository.py:62-89` `current_relation_generation_statement`：以 `note_content.db_version == generation` 为栅栏；`:68-80` 规定 **NoteContent→Entity/Relation 的加锁顺序**；`:77-79` PostgreSQL 渲染 `FOR UPDATE`，SQLite 故意不加、靠单写者串行 | 过期写入者落地关系行，导致观测重复（#1214）与死锁（#1213/#1224） |
| 文件 checksum 守卫 | `runtime/note_file_guards.py:72-106`：目标文件存在且 checksum≠期望即抛 `RuntimeFileConflictError`；`:83-85` 缺文件不算冲突 | 物化覆盖用户在磁盘上的手改 |
| 冲突落状态 | `indexing/note_materialization_runner.py:803-819` 捕获后写 `external_change_detected` 并返回 `conflict` | 冲突可查询、可重试，不丢事件 |

**c. 并发模型**：进程内**有界 worker 池**，按 `(project_id, entity_id)` 哈希路由到同一 worker、FIFO，保证同一 note 的物化永不并发（`index/note_content_materialization.py:59-99`，注释给出 p99 崩溃与误报冲突的成因）（A）。SQLite 侧 `PRAGMA journal_mode=WAL`、`busy_timeout=10000`（`db.py:230-232`）（A）。

**d. 变化检测**：按 **checksum** 而非 mtime 分类为 new/modified/deleted/moved，移动用 checksum 反查（`indexing/change_planning.py:114-180`）；`change_detector.py:33-39` 为 SQLite 999 绑定参数上限分块。监听用 `watchfiles.awatch`（`index/watch_service.py:20`）（A）。

**e. 检查点与运行状态**：`indexing/progress.py:23-137` `VectorSyncProgress` 既是进度也是**持久化检查点文档**，落稳定 JSON、按 `next_index` 续跑、容忍已退役字段（`_known_checkpoint_fields`）。运行级心跳与陈旧判定在 `indexing/project_index_workflow_stale.py:26-58`（有未完成批则保活，否则标记失败）（A）。

**f. 投影（导出）机制**：`indexing/wiki_projector.py:22-31,277-368` 是**确定性投影规划器**：带 `projector_version`、`through_partition_position` 源水位与 `current_output_watermark` 输出水位，禁止回退，若源变更未物化则**推迟投影**而不是写半成品；保留 `index.md`/`log.md` 文件名（A）。状态枚举 `current/uninitialized/outdated/partial/conflicted`（`index/local_wiki_projection.py:40-48`）。

**g. MCP + 多宿主打包（Agent 集成向导最直接素材）**

- 单 FastMCP server（`mcp/server.py:258`），17 个 `@mcp.tool`，工具名统一 `bm_` 前缀（`mcp/tools/write.py:65-66` 的 `name="bm_write"`；`mcp/server.py:236-256` 的 instructions 同样以 `bm_` 描述），传输支持 stdio/streamable-http/sse（`cli/commands/mcp.py:40-58`）（A）。
- 宿主侧是**薄外壳 + 单一入口**：`plugins/claude-code/hooks/hooks.json` 只声明 `SessionStart`（timeout 20s）与 `PreCompact`（120s），命令是 `uv run --script …session_start.py`；脚本本身是零逻辑启动器，把 stdin 原样传给 `bm hook session-start --harness claude`，**任何异常都 exit 0**（`plugins/claude-code/hooks/session_start.py:13-25,63-68`）（A）。
- 逻辑集中在 `cli/commands/hook.py`：契约见 `:9-32`（fail-open、图数据必须围栏为「参考数据而非指令」、退役 `stop` 动词保留为 no-op JSON：`:1331-1336`）；brief 上限 10,000 字符、单查询 10s（`:76-80`）；**反注入围栏**按数据内最长反引号计算 fence（`:704-717`），围栏外放指导、围栏内放图数据（`:815-830`）（A）。
- 安装/卸载：`bm hook install/remove` 写**用户级**宿主配置，用**归属正则**识别自己的条目（`:1373-1375`），剥离时保留用户条目与其位置（`:1481-1496`），配置以 tmp+`os.replace` 原子写并保持原文件权限（`:1520-1549`），重复安装幂等（`:1560-1607`）；并有「PATH 上的旧 CLI 是否支持 hook 组」探测（`:1378-1424`）（A）。
- `.mcp.json` 采用 `uvx --prerelease=allow basic-memory mcp` 形态（`plugins/codex/.mcp.json`）；Claude 插件同时提供 marketplace 清单（`.claude-plugin/marketplace.json`）（A）。
- 「写前必读」**并未在代码中强制**：只提供读取返回 checksum、写入可带 `expected_checksum` 的 CAS（`mcp/tools/edit.py:44-48,116`；`write.py:72-73,143-149`）。读侧是带 epoch 失效的读缓存（`read_cache/contract.py:1-21`）（A）。

**h. 存储与检索**：SQLite FTS5 为主，BM25 权重把 title 设为正文的 5 倍并对精确标题排序优先（`repository/sqlite_search_query.py:251-261`、`:341-348`）；可选语义层 `sqlite_vec`/pgvector + FastEmbed 本地 ONNX（`repository/fastembed_provider.py:1-20`），provider 工厂带进程内缓存（`repository/embedding_provider_factory.py:24-41`，注释记录 2.3GB 模型重复加载事故 #872）（A）。项目隔离靠每个 Repository 的 `project_id` 过滤（`repository/repository.py:30-44`）；本地/云按项目 `ProjectMode` 路由（`config_models.py:44-49`、`runtime/mode.py:34-60`）（A）。

### 2.2 对 V1 的判断

**Borrow（设计）**

1. ADR-0001 所需的「库为权威 + 文件为投影」在 basic-memory 里已有**完整可命的实现范本**：`db_version` CAS + `db_checksum`/`file_checksum` 双 checksum + 物化状态机 + 冲突单独状态。方向与 ADR-0001 相同（它的 `docs/DOMAIN_MODEL.md:208` 分支），照搬概念、重写实现。
2. generation fence 与「先 NoteContent 后 Entity，按 id 排序」的加锁顺序——即便 V1 单进程串行，也建议预留该不变量，否则页级并发 2–3 会引入同类问题。
3. 按 `(项目, 条目)` 路由的有界 worker 池：直接对应 V1「单仓库串行、页级并发 2–3、知识卡发布串行」。
4. 投影的**双水位 + projector_version**：对应「导出投影可重建」「增量重写受影响单元」；水位比「按 mtime 猜」可靠。
5. 检查点模型（进度即文档、稳定字段、容忍退役字段）与陈旧运行判定：对应「检查点续跑、崩溃恢复」。
6. 宿主安装器的**归属标记 + 外科式剥离 + 原子写 + 幂等**：正是「安装向导支持卸载、只读模式、不改 Qoder 数据」的工程答案。
7. Fail-open hook + 围栏式注入：对应「知识不可用时明确告知模型」与 prompt-injection 边界。

**Adapt（需改造）**

- 变化检测：它按 checksum 全量对账；V1 直接认 Git 提交差异（ADR-0003），应改成 `git diff` 分类，checksum 只用于物化冲突。
- 项目路由：它是 local/cloud 双模；V1 仅本地，保留接口、删掉云分支。
- 读缓存：它用 epoch 失效；V1 只读浏览 + 快照切换，先用「按快照版本建只读连接」更简单，缓存后置。
- 检索：FTS5 可借；FastEmbed 可借，但需评估 Windows 打包体积与首启下载。

**Avoid**

- 「文件为真相」的文件优先流（`DOMAIN_MODEL.md:202`）与 derived-state 的宽松审查口径（`AGENTS.md:152-176`）：在 V1 里导出投影必须逐字节可复现，不能拿「下次索引会收敛」兜底。
- Postgres/云队列/多租户、HTTP MCP 传输、read-cache、Reranker 等非 V1 复杂度。
- Stop hook：basic-memory 已把 `stop` 退役为 no-op（`hook.py:1331-1336`）；我们的「回合结算」需自行设计，不能参考它的 Stop 语义。

### 2.3 许可与耦合代价

- 根 LICENSE 为 AGPL-3.0（`LICENSE:1`），`pyproject.toml:7` 声明 `AGPL-3.0-or-later`（A）。**复制任何源码文件/函数体进我们的产品即构成衍生作品**，分发（含桌面安装包）须以 AGPL 提供完整对应源码；闭源分发不可行。
- 文档与 skills 文本同样受版权保护：`plugins/claude-code/DESIGN.md`、`skills/*/SKILL.md` 的措辞不能整段搬。
- 许可矛盾需法务确认：`plugins/claude-code/README.md:245-247` 与 `skills/README.md:180-182` 自称 **MIT**，但这两个目录**没有 LICENSE 文件**（A：`find plugins -iname LICENSE` 为空），仅 `integrations/openclaw/LICENSE` 是 MIT，hermes/pi 是 AGPL。在澄清前应按 AGPL 处理。
- 可安全借鉴的边界：**机制、协议、状态机、命名与不变量**属于思想，可读后重写；**代码文本、注释、docstring、测试夹具、文档措辞**不可复制。重写时不得留下「结构性逐行对照」痕迹。
- 耦合代价低（纯 Python/SQLite，无外部服务），但它的代码风格（大量 Protocol、`type` 别名、Pydantic 边界）与 V1 技术栈未定；照抄会连带其复杂度。

## 3. mem0（Apache-2.0，Python + TS）

### 3.1 关键机制事实

**a. provider 抽象形状**（五类：LLM/embedding/vector store/graph/reranker，`mem0/AGENTS.md:37-52`）：

- 极薄 ABC：`class LLMBase(ABC)`，只做 config 归一化、`_validate_config`、模型能力探测（reasoning / `max_completion_tokens`）（`mem0/llms/base.py:1-55,56-120`）（A）。
- 配置：`LlmConfig{provider, config: dict}` + 白名单校验（`mem0/llms/configs.py:7-30`）；vector store 默认 `qdrant`，校验时按 provider 动态 import 对应 config 模块（`mem0/vector_stores/configs.py:7-10,45-60`）（A）。
- 工厂：`provider_to_class` 字符串表 + `importlib` 惰性加载 + `register_provider(name, class_path, config_class)` 运行期注册 + `get_supported_providers`（`mem0/utils/factory.py:29-149`）。配置对象在「基类 config / dict / provider 专用 config」间转换，并只转发目标 config 接受的字段（`:93-120`）（A）。

**b. 抽取-更新流水线的组织方式**：OSS 现行是 **V3 六阶段批处理**（`mem0/memory/main.py:918-1060`）：

0. 上下文（取该 session 最近 10 条消息）；1. 用 query embedding 检索 top-10 既有记忆；2. **单次** LLM 抽取（ADD-only prompt）；3. 批量 embed，失败逐条回退；4/5. **md5 哈希去重**（既有 + 本批）；6. 批量持久化 + 写 history（A）。
- 反幻觉手段：把既有记忆的 UUID **映射成小整数 id** 再交给模型（`:935-940`）。
- 与文档一致：`README.md:68`「Single-pass ADD-only extraction -- one LLM call, no UPDATE/DELETE」；代码只引用 `ADDITIVE_EXTRACTION_PROMPT`（`configs/prompts.py:468`、`main.py:944`）。**遗留的 ADD/UPDATE/DELETE 决策 prompt 仍在 `configs/prompts.py:408-462`，但 main.py 已不再调用**（A）——属死代码/平台侧遗留，不应作为「它现在这样做」的证据。
- 审计日志：本地 SQLite `history(memory_id, old_memory, new_memory, event, …)` + `messages`（`mem0/memory/storage.py:12-128`），并带一次表结构迁移（`:20-100`）（A）。
- 检索：向量 + 关键词 BM25 + 实体加权 → `score_and_rank`（`main.py:1642-1700`）；BM25 用 lemmatized 文本（`:1028`）。

**c. 发布结构（对「桌面内嵌 MCP server」的参考）**

- Python 包与 TS 包**各写一遍**核心（`mem0-ts/AGENTS.md:1-20`：`client/` 托管 + `oss/` 自托管），不是共享内核；FastAPI server（`server/main.py:146-370`）是独立 Docker 部署物，与桌面内嵌场景不同（A）。
- 真正值得参考的是**宿主插件**：`integrations/agent-plugin-core/` 是唯一共享源（python/ typescript/ skills/ build/ conformance/），各原生插件目录（claude-code/cursor/codex/kimi/antigravity）只保留 manifest、宿主适配器与 `plugin-build.json`，`core/` 与 `skills/` **由构建生成并提交**（`integrations/agent-plugin-core/README.md:5-40`）（A）。
- 构建用**模板 token**（`PLUGIN_ROOT`/`PLUGIN_DATA`/`COMMAND_PREFIX`/`HARNESS_ID`…）渲染各宿主差异（`build/build.py:25-50`）；`conformance/run.py` 一次跑完全部宿主的构建与测试（A）。
- Claude 插件载荷：`hooks.json` 覆盖 SessionStart/UserPromptSubmit/PostToolUse/PostToolUseFailure/SubagentStart/SubagentStop/Stop/PreCompact/SessionEnd，均带 timeout；`.mcp.json` 用 `${CLAUDE_PLUGIN_ROOT}/core/mcp_server.py` + `${CLAUDE_PLUGIN_DATA}`（A）。`plugin.json` 声明 `userConfig`，API key 标 `sensitive`（`integrations/claude-code-plugin/.claude-plugin/plugin.json:16-30`）。
- 失败处理：所有 hook 经 `entry_point` 包裹，异常记日志后 `SystemExit(0)`（`python/hook_runner.py:368-385`）（A）。
- 隐私相关：secret 正则脱敏（`python/memory_core.py:140-174`）、抽取输入 token 预算与切分（`:1707-1791`）（A）。

### 3.2 对 V1 的判断

**Borrow（设计）**

1. provider 层形状：**薄 ABC + 每类一个 config 模型 + 字符串注册表工厂 + 运行期注册**。对 V1 直接映射为「生成端点（OpenAI-compatible / Anthropic）+ 离线 embedding + 可换线上 embedding」三类，且天然支持「内置默认 + 用户替换」。
2. 「配置对象只把目标 provider 接受的字段转发过去」这一细节（`factory.py:108-117`）：能力预检不满足时明确报错，而不是靠 try/except 吞掉。
3. 多宿主分发：**共享 core + 每宿主一个薄壳 + 构建期模板 + 一致性校验**。V1 只两个宿主（Claude Code、Qoder），这套结构可等比缩小成一个 `core` + 两份 manifest/hooks，并用一个 `conformance` 脚本保证两边 MCP 工具名、Skill 名、hook 载荷一致。
4. 批处理的阶段划分与「批量 embed 失败逐条回退 + 哈希去重 + 批量持久化」：可搬到页级/卡级生成，作为幂等与重试的单位。
5. hook 的 fail-open 与脱敏/预算工具函数：与 basic-memory 同向，可交叉验证。

**Adapt**

- ADD-only 模型：适合「个人事实累积」，不适合「仓库知识」——V1 必须支持按页/卡身份的 update/delete 与关系解除。可借其「单次调用 + 结构化 JSON + id 映射」，不可借「永不更新」。
- 五类 provider 中 graph/reranker 不在 V1；vector store 也不必是独立可插拔层（桌面单机可直接 SQLite+向量扩展）。
- history 表可映射为我们的**审计表**，但要加宿主、说明、commit 字段（其表没有）。

**Avoid**

- `user_id/agent_id/run_id` 三种 scope 语义、app_id、托管平台耦合、PostHog 遥测、Qdrant 默认（桌面加一个向量库进程不划算）。
- 双 SDK 各写一遍：对两个宿主 + 单桌面应用是纯负担。

### 3.3 许可与耦合代价

- Apache-2.0（`LICENSE:1`；`pyproject.toml:11`）（A）：允许复制与修改，需保留版权/NOTICE 与变更说明，附专利授权。**这是三仓中唯一可以较放心「小段直接复用」的许可**（例如脱敏正则、构建脚本骨架、令牌预算函数）。
- 但注意：`plugin.json` 对插件包单独声明 `license: Apache-2.0`，与根一致；其 TS 侧 pnpm/tsup 工具链与 V1 技术栈未定捆绑。
- 耦合代价：低到中。它的代码面向 Python 3.9（`mem0/AGENTS.md` 首段），风格与 basic-memory 不同；直接混用两套风格会产生维护分裂。

## 4. dsh-mnemon（MIT，TypeScript/pnpm）

### 4.1 关键机制事实

**a. 组合式视图的建模**（`src/core/contracts/view.ts`）：

- **View 是不可变、按回合钉住的结果对象**：含 `digest`、`runtimeGeneration`、`strategyInstanceKey`、`projection: MemoryViewFragment[]`、`routes`、`readGrants`、`actionOffers`、`consistency`、`explanation`、`diagnostics`（`view.ts:369-390`）（A）。
- 片段：`{id, sourceInstanceKey, mode, text, revision, provenance}`（`:287-294`）；`mode` 区分 eager / 路由封面（`turns.ts:44,51`）。
- **预算对象**：`MemoryViewBudget{maxProjectionCharacters, maxRoutes, maxActions, maxEvidenceResults, maxEvidenceCharacters}`，默认 64KB/16/16/16/16KB（`view.ts:214-234`）；每条 route 另有 `maxCalls/maxResults/maxCharacters`（`:340-355`）。
- **权限与证据分离**：`readGrants` 只给 Host，模型只见 Wake 文本 + route/action 的 schema 与 id；查询返回 `MemoryEvidence`（含 provenance、`truncated`），写入返回 `MemoryMutationReceipt`（`view.ts:392-410`、架构文档「View data flow」）。

**b. 供给时机与校验**

- Strategy 只产出 `MemoryViewSpec`（提案），Core 逐项校验：source 存在/能力匹配/route 与 action 数量不得超 `min(strategy.maxRoutes, budget.maxRoutes)`，片段超 `maxCharacters` 直接抛错（`src/core/composition.ts:241-278,328,678`）（A）。
- 注入：Host 在回合开始时组装，把 `eager` 片段 + 工具名 + **引号包裹的 route JSON** + 可用性诊断拼成 Wake 文本（`turns.ts:38-73`），作为独立插件消息追加（`src/host/lifecycle.ts:1474-1475`）；子代理复制父回合 View 的投影但有自己的 turn 与预算。

**c. 世代与租约（与 ADR-0002 最贴近）**

- `ComposableMemoryTurnManager` 保证**一个 turn 钉住一个 View 与一个 generation**；每次 route/action 执行再单独 acquire 一个 lease（`turns.ts:84-186`）。
- generation 状态机 `serving → draining`，有租约的旧世代延迟回收；移除必需贡献会 retire 当前 serving 世代（`generation.ts:59-160`）（A）。
- 架构文档明确：写入产生 receipt，**后续回合看到新 revision**；并发子代理不能替换父回合的授权；失败/取消/部分成功不混为一谈（`docs/en/development/architecture.md`「Lifecycle and failures」）。

**d. 宿主形态与耦合**：cordis 插件框架 + `cordis.patch.yml` 描述 Entry 树（`cordis.patch.yml:1-40`）；`package.json:182-197` 对 `@deepseek-ai/dsh*` 版本区间锁得很窄；18 个 `plugins/dsh-mnemon-*` 包（source×4、strategy×5、provider×9）；`provider-lab/` 是 docker-compose 起的本地 provider 测试床（`provider-lab/README.md:1-30`）。每个 source 包自带 `presentation/`、`client/`、`contracts` 导出（`plugins/dsh-mnemon-source-documents/package.json:1-40`）。

### 4.2 对 V1 的判断

**Borrow（设计）**

1. **View 的字段设计**是 V1「会话启动注入 ≤3KB + 检索工具」的成熟范式：投影片段（带 revision/provenance）+ 路由（带 id/schema/预算）+ 诊断（不可用源要显式说明）。V1 的 3KB 注入可以视为「只有一个 eager 片段、route 数为 0」的退化 View。
2. **预算分层**（根回合预算 ⊃ 每个 source 的字符额度 ⊃ 每次 route 的 maxCharacters/maxCalls）：直接对应「注入长度上限 + 检索结果条数/字符上限」，且能防「某个知识域挤占全部预算」。
3. **世代 + 租约 + draining**：与「发布快照切换指针、旧快照在无读者时回收」同构，是实现「生成期间已发布快照的浏览与检索不被阻塞」的现成模型。
4. **证据/回执与授权分离**：对应「写入落审计」「应用界面只读」；`readGrants` 不下发给模型这一点值得照搬为「快照 id 可公开、写权限令牌不下发」。
5. `consistency: exact-snapshot | namespace-pinned-live-read`（`view.ts:18`）：V1 的「回合内视图固定」应显式声明为 exact-snapshot，避免后续误判。

**Adapt**

- 它是「多源 + 策略选择」框架；V1 只有一个知识包源，可直接简化为「单源 View」：保留片段/预算/租约/诊断，去掉 Strategy 与 extension slot。
- 它的 Wake 是 64KB 默认、JSON 路由说明；V1 是 3KB 标题树 + Digest 概览，措辞与结构需重写（且不能直接借它的 Runtime 快照格式）。

**Avoid**

- cordis 与 DSH 的 Entry/Fiber/Client/Slot 体系、React 页面插槽、`@deepseek-ai/dsh*` 版本耦合：这是单宿主深度绑定，与「不绑定单一 IDE」直接冲突。
- 18 包 monorepo 与 provider-lab docker 测试床：对 Windows 单机应用是过度分层。
- 自演进 skills/回测体系：不在 V1。

### 4.3 许可与耦合代价

- MIT（`package.json` 的 `"license": "MIT"`；`LICENSE`）（A）：可复制与商用，保留版权与许可声明即可；**三仓中复用代码成本最低**。
- 但代码耦合到 DSH 运行时类型，能直接搬的只有 `view.ts` 的**类型形状**与 `generation.ts` 的**租约状态机**这类纯逻辑；搬过来还要重写成我们的领域语言，收益不如「读设计重写」。
- TS 工具链（pnpm + tsdown + vitest）与 V1 技术栈未定绑定。

## 5. 横向主题

**5.1 真相源与派生索引的同步**

basic-memory 提供了同一问题的两种答案：文件优先（对账 + 重新索引）与库优先（accepted row + 物化状态机 + checksum 守卫 + 栅栏）。ADR-0001 选的是后者，因此可借的是：`db_version` CAS、双 checksum、物化状态机、栅栏与锁序、按条目串行。**必须放弃**它的「派生状态可以永远滞后、靠下次收敛」的默认容忍度——我们的导出投影是对外承诺，滞后要显式呈现（它用 `file_write_status` 呈现，这点可借）。mnemon 的「回合钉住不可变 View、写入出回执、下一回合看新 revision」与「写即发布 + 双基线」同构，可交叉验证语义。

**5.2 MCP + hooks + skills 的分发与安装**

两条路线：basic-memory **写用户级宿主配置 + 归属正则外科式卸载 + 原子写**（适合「应用内向导直接改宿主配置」）；mem0 **共享 core + 构建期生成各宿主原生包 + conformance 校验**（适合「维护多个宿主、要求一致性」）。V1 是两个宿主 + 应用内向导，合理组合是：mem0 的「单 core + 两壳 + 一致性测试」结构，加 basic-memory 的「归属标记 + 幂等 + 原子写 + fail-open」安装语义。注入载荷两边不一致（basic-memory 用 stdout 纯文本，mem0 用 `hookSpecificOutput.additionalContext`），**这是需要按宿主逐一验证的契约**，不能假定通用。

**5.3 provider 抽象**

mem0 是唯一有完整五类 provider 抽象的仓库，形状可直接借（薄 ABC、每类 config、字符串注册表、运行期注册、字段过滤转发）。basic-memory 只覆盖 embedding/rerank，但其「provider 工厂 + 进程内缓存 + 模型加载失败识别与缓存清理」（`embedding_provider_factory.py:24-41`、`fastembed_provider.py:20-35`）是桌面端离线模型的实用补充。

**5.4 生成流水线可借的组织手段**

三者都没有仓库→Wiki 流水线，但有四种可迁移的组织手段：mem0 的**阶段划分 + 单次结构化调用 + 哈希去重 + 批量回退**；basic-memory 的**检查点即文档 + 陈旧运行判定**；basic-memory 的**双水位投影 + projector_version**；mnemon 的**提案→Core 校验→发布**两段式（策略不可直接写状态）。V1 的「全量/增量 + 检查点 + 失败项可重试 + 发布快照」可由这四者拼出骨架，生成内容本身仍需另找模型编排方案。

**5.5 多宿主插件形态**

mem0 与 basic-memory 都是「manifest + 薄 shim + 单一 CLI 入口」，差别在安装位置（用户级配置 vs 插件 marketplace）。mnemon 是反面教材：插件即宿主扩展点，离开 DSH 无法运行。V1 应坚持「MCP server 是唯一能力面，hooks/skills 只是薄壳」，避免把业务逻辑放进宿主插件。

## 6. 汇总映射表

| V1 能力 | 借鉴来源 | 方式 | 许可约束 | 迁移代价 |
|---|---|---|---|---|
| 应用私有库为真相、导出为投影（ADR-0001） | basic-memory `note_content` + 物化状态机 + 双 checksum | 设计借鉴（重写） | AGPL：不可复制代码/注释 | 中：需自建快照与投影两层，概念已清楚 |
| 写入并发与冲突（写即发布、审计） | basic-memory db_version CAS / 文件 checksum 守卫；mnemon receipt | 设计借鉴 | AGPL / MIT | 低：单进程内可实现条件更新 + 冲突状态 |
| 发布快照切换与旧版本回收 | mnemon generation serving/draining + lease | 设计借鉴 | MIT（可直接移植状态机逻辑） | 低：纯内存/库表状态机 |
| 会话注入 ≤3KB + 检索工具面 | mnemon View 片段/路由/诊断 + 分层预算；basic-memory 围栏注入 | 设计借鉴 | MIT / AGPL | 中：需按 3KB 重写预算与措辞 |
| MCP 读写工具（含 prefix、只读模式） | basic-memory `bm_` 前缀与 instructions；mem0 工具集拆分 | 设计借鉴 | AGPL / Apache-2.0 | 低：FastMCP 等框架无关 |
| 写前必读 + 写入带审计 | basic-memory `expected_checksum` CAS；mem0 history 表 | 设计借鉴（它未强制读前写） | AGPL / Apache-2.0 | 低：额外加「读令牌」即可强制 |
| Agent 集成向导（安装/卸载/只读） | basic-memory 归属正则 + 原子写 + 幂等；mem0 多宿主生成 + conformance | 设计借鉴；构建脚本可小段复用（Apache-2.0） | AGPL 禁复制；Apache-2.0 保留声明 | 中：Qoder 侧契约未验证 |
| hooks（SessionStart/Stop/回合结算） | basic-memory fail-open 薄壳；mem0 全事件 hooks.json | 设计借鉴 | AGPL / Apache-2.0 | 中：Stop 语义两边都不能照搬 |
| provider 层（生成/embedding/可换线上） | mem0 五类抽象 + 工厂；basic-memory FastEmbed 与工厂缓存 | 设计借鉴；小段代码可复用（Apache-2.0） | Apache-2.0 需 NOTICE；AGPL 禁复制 | 低–中：取决于技术栈 |
| 全量/增量生成、检查点、失败重试 | mem0 阶段化流水线；basic-memory 检查点文档 + 陈旧判定 | 设计借鉴 | Apache-2.0 / AGPL | 中：生成编排本身需新设计 |
| 增量重写受影响单元 | basic-memory 双水位 + projector_version | 设计借鉴 | AGPL | 低：概念可直接映射 |
| 结构校验（页面字节/引用/链接/卡字段） | 无直接来源（三者皆无） | — | — | 需自建 |
| 检索（全文 + 语义） | basic-memory FTS5 + BM25 权重 + 可选向量；mem0 混合排序 | 设计借鉴 | AGPL / Apache-2.0 | 低–中：SQLite 方案成熟 |
| 导出/导入整包 | basic-memory 投影确定性（水位/版本/reserved 文件名） | 设计借鉴 | AGPL | 低 |
| 密钥存钥匙串、日志脱敏 | mem0 脱敏正则 + 敏感配置字段 | 代码可复用（Apache-2.0） | 保留声明 | 低 |
| 零遥测 | 三者反向证据（mem0 有 PostHog、mnemon 有 telemetry） | Avoid | — | — |

## 7. 仍需拍板的技术决策（只列问题与证据）

1. **技术栈与单一语言**：basic-memory 证明 Python + FastMCP + SQLite 足够覆盖物化/索引/MCP；mem0 为双 SDK 付出双写代价；mnemon 证明 TS 侧类型化 View 很好用但绑定 DSH。问题是：应用、MCP server、导出器是否必须同语言？证据：`mem0-ts/AGENTS.md:1-20`、`mem0/memory/main.py:918-1060`、`basic-memory/src/basic_memory/mcp/server.py:258`。
2. **快照的物理形态**：`note_content` 式「markdown 存库、文件为物化副本」还是「快照目录 + 指针文件」？basic-memory 选前者并为此付出物化状态机与冲突状态；V1 是否需要同等粒度？证据：`models/knowledge.py:242-300`、`AGENTS.md:152-176`。
3. **并发基座**：SQLite 单写者（WAL + 10s busy_timeout，`db.py:230-232`）能否支撑「页级并发 2–3 + 写即发布」？还是需要进程内串行队列（basic-memory 的 worker 池思路）？证据：`index/note_content_materialization.py:59-99`。
4. **离线 embedding 的打包方式**：FastEmbed ONNX（`fastembed_provider.py:1-20`，注释提示 2.3GB 模型与重复加载风险）还是 SQLite 向量扩展 + 小模型？影响安装包体积与首启体验。
5. **「写前必读」是否强制**：basic-memory 只做 checksum CAS、不强制读（`mcp/tools/edit.py:44-48`）。V1 若强制，需要读令牌 + 失效规则；若不强制，ADR-0002 的「写前必读」只是流程约定。
6. **导出投影的确定性粒度**：是否给每个知识域单独的 projector_version（basic-memory 全项目一个版本，`wiki_projector.py:22-31`）？升级投影器时全量重写还是按版本迁移？
7. **Stop hook 与回合结算的降级契约**：basic-memory 已退役 Stop（`hook.py:1331-1336`），mem0 用 Stop + SessionEnd 双触发（hooks.json）。V1 的「宿主不支持时降级为下一次编辑时结算」需要各自宿主的真实事件表来定。
8. **多宿主代码组织的规模**：mem0 的「core + 生成 + conformance」是为 5+ 宿主设计的；V1 只有 2 个宿主，是否值得引入构建期生成与一致性测试（`agent-plugin-core/README.md:5-40`、`build/build.py:25-50`）。
9. **我们的开源许可**（V1 待定，`docs/requirements/v1.md:139`）：若计划闭源，AGPL 仓只能读设计；若接受 Apache-2.0，可复用 mem0 小段代码并保留 NOTICE。此决策反向约束第 6 节「代码复用」列。

## 8. 不确定 / 未验证项

1. **Qoder 的 hooks 事件名、MCP 配置路径与注入载荷格式**：三仓中只有 basic-memory 支持 claude/codex/pi，mem0 支持 claude-code/cursor/codex/kimi/antigravity，**均无 Qoder**（A：`hook.py:70-74`、`claude-code-plugin/plugin-build.json`）→ 未验证。
2. **basic-memory 插件目录是否真的是 MIT**：README 自称 MIT 但无 LICENSE 文件，根许可为 AGPL（A）→ 需法务确认，本文按 AGPL 处理。
3. **basic-memory 云侧队列 worker 与定时 orphan sweeper 的实现**：不在 OSS 仓内（`AGENTS.md:152-176` 提及）→ 未验证。
4. **mem0 托管平台侧是否仍走 ADD/UPDATE/DELETE**：OSS 只走 ADD-only，但 `configs/prompts.py:408-462` 仍保留决策 prompt，无法从本仓确认平台行为 → 未验证。
5. **mnemon 的 Wake 在真实 3KB 级预算下的截断策略**：其默认 64KB、按 src 字符额度截断（`composition.ts:328`），未验证小预算下的降级顺序。
6. **mnemon 的 `readGrants` 在下发/执行时的具体校验路径**：架构文档描述清晰，但 `src/core/composition.ts` 与 Host 的边界未逐行核对 → 部分未验证。
7. **basic-memory 的 `bm_edit`/`bm_write` 在并发下的端到端行为**：仅核对了 CAS 与冲突状态，未核对 API 层 409 的返回形态。
8. **三仓的测试是否覆盖上述机制**：按要求未运行测试，未核对覆盖率。
