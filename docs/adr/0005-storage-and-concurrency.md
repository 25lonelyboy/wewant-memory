# 存储、快照与并发模型

- 状态：accepted（向量缓存键由 [ADR-0009](./0009-storage-seam-and-transactions.md) 修正为包含模型身份；存储 seam 与事务归属见 ADR-0009）
- 日期：2026-12-14

**上下文**：ADR-0001 以应用私有库为真相，ADR-0002 要求写即发布、双基线与条目级结算；同时要支持回滚、增量更新、页级并发 2–3 与写前必读。

**决定**：

- SQLite（better-sqlite3，WAL，`busy_timeout=10000`，写事务用 `BEGIN IMMEDIATE`）；core 进程内单一写队列串行化所有写入；读走 WAL 并发。
- 内容版本化 + 不可变快照清单（copy-on-write）：`item`（稳定身份）、`item_version`（内容、hash、作者、基于 commit）、`snapshot`（父快照、生成基线、状态）、`snapshot_item`（清单与树位置）、`snapshot_relation`、`item_baseline`（条目级结算水位）、`audit_event`。发布切指针；编辑加新版本与新快照；回滚切指针；默认保留最近 20 个发布快照，未引用版本延迟 GC，审计保留。
- 检索：SQLite FTS5 + sqlite-vec 混合；随包分发一个约 30–50MB 的量化多语言 embedding 模型（384 维，具体选型经基准 spike 决定）；线上 embedding 作为 provider 覆盖；向量按 `content_hash` 缓存；只索引当前发布快照，回滚复用向量。
- 写前必读强制：读工具返回 `version_id + content_hash`，写工具必须携带 `expected_version`，不匹配返回冲突；MCP 写工具不设审批门。
- 导出：从快照清单做确定性投影，manifest 带 `format_version`、`snapshot_id`、`baseline_commit` 与内容哈希。

**理由**：避免每个快照完整复制内容导致存储线性膨胀；不可变快照让发布、回滚与并发读者无需锁；版本化内容与条目级水位让增量更新和回合结算自然成立；CAS 把“写前必读”从流程约定变成可验证约束。

**后果**：

- 表结构与 GC 更复杂；迁移前向执行并在迁移前备份。
- 写队列串行化写入；页级 LLM 调用可并发 2–3，但写回、知识卡发布串行。
- 随包 embedding 模型增大安装包，首次加载占用 CPU；放 worker 中懒加载。
- 历史快照不可全文检索；回滚只恢复发布指针，检索索引按目标快照重建或复用。

**考虑过的方案**：每个快照完整复制（简单但存储膨胀）；快照目录 + 指针文件（与 ADR-0001 冲突）；Postgres（单机桌面过度设计）；仅靠 Skill 约定写前必读（不可验证）。
