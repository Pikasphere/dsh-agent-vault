# 性能分层测量与低风险优化（2026-12-02）

用户诉求："插件严重拖累速度，分析原因。" 插件影响速度有三个互不相干的面：**模型回合**（每步注入与钩子）、**启动**（apply 与后台预热）、**界面**（面板轮询与渲染）。本文分别量，并区分"插件自身 CPU"与"注入给模型的体积"。

脚本：`node scripts/perf-layers.mjs --root <memory 副本> --sessions <sessions 目录> --json`。
所有数字都在**真实数据的副本**上测得，不写线上根目录。

## 0. 测量环境与数据

- 机器：本机（AMD RX 9070 GRE / NVMe），Node v24.14.1，插件 `dsh-agent-vault` 2.2.4（main @ 7eef4f7）。
- 数据快照（`~/.dsh/agent-memory`，2026-12-02）：
  - memory root 115 MB（238 文件）＝ `journal/` 58 MB + `index/` 31 MB + `models/` 23 MB + memory/agents 等
  - 知识库 326 条 / 1.3 MB；会话日志 298 个 / 175 MB；62 个 agent、64 条 binding
  - `index/compaction.jsonl` 在 11-29 轮转后为 1.8 MB（sleep 补丁生效）
- 复现：

```bash
cp -a ~/.dsh/agent-memory /tmp/perf/mem          # 约 116 MB
node -e 'const fs=require("fs");const p="/tmp/perf/mem/settings.json";const s=JSON.parse(fs.readFileSync(p,"utf8"));s.knowledgeDir="/tmp/perf/kb";fs.writeFileSync(p,JSON.stringify(s,null,2))'
cp -a ~/Agent-knowledge /tmp/perf/kb
node scripts/perf-layers.mjs --root /tmp/perf/mem --sessions ~/.dsh/sessions
```

## 1. 表格：分层 before → after

| 层 | 指标 | 改前 | 改后 | 说明 |
|---|---|---|---|---|
| **每步注入** | `agent-memory` prompt section 构建（绑定会话） | **319.7 ms p50** | **0.15 ms p50** | 每个模型步都重建一次（DSH `agent.ts` 的 `preStep()` → `systemPrompt.assemble()`），原先每次 `store.state()` |
| | 同上（未绑定会话） | 301.7 ms | 0.06 ms | 同上 |
| | prompt section 体积 | 3.2 KB（绑定）/ 4.3 KB（未绑定） | 不变 | 注入本身很小，问题在构建耗时 |
| | `agent/pre-step` 钩子链（2 个，共 5 个 handler） | 0.02 ms | 0.02 ms | archive gate 读 archives.json，sleep 只排队 |
| | 工具 schema 体积（每请求） | 14.8 KB / 19 个工具 | 不变 | ≈ 4k tokens/请求，见 §5 移交 |
| **宿主轮询** | `GET /state`（冷缓存） | 370–377 ms | 345 ms | 首次或缓存被写操作作废时 |
| | `GET /state`（热缓存） | 370–377 ms | **0.85 ms** | 5 s 轮询的常态路径 |
| | `POST /op`（op=state，含 state 回包） | **667.9 ms** | **1.6 ms** | 之前每次 op 算两遍 `store.state()` |
| | /state payload | 134 KB | 134 KB | 5 s 一次 → **94 MB/小时/面板**，见 §5 移交 |
| **召回** | 单次 `agent_recall`（热，会话层开，raw store） | 372 ms p50 | — | recall 的 `syncVectors()` 每查都读 `store.state()` 当语料戳 |
| | 单次 `agent_recall`（热，会话层开，生产路径=缓存 store） | 372 ms | **64 ms p50** | 缓存命中后只剩正则实体抽取/词法排序 |
| | 单次（热，会话层关，缓存 store） | — | **27.6 ms** | 会话层默认移出可再省 ~37 ms/次 |
| | 首次搜索（会话层开/关） | 1030–1127 ms / 400 ms | 744 ms / **57 ms** | 会话层首次解析 transcripts 很贵 |
| | `prepare()`（模型 + 向量同步） | 2044 ms（raw store） | 1547 ms（缓存 store） | 仍有 ~1.5 s：实体抽取正则、journal 全量解析、全量哈希（recall.js 范围） |
| | 首建（向量不存在，会话层开/关） | 2961 ms / 1800 ms | — | 会话层贡献 **+1.16 s** |
| **启动** | `createStore()` | 0.14 ms | 0.14 ms | |
| | `apply()` 总耗时 | 47–79 ms | 50–53 ms | 其中 createRecall ~4–35 ms、createTeam ~8–15 ms |
| | embedder 加载（`embed.js`） | `load()` 64 ms，8 条文本 embed 10 ms（≈1.3 ms/条） | 不变 | 模型 23 MB / 512 维；不是预热大头 |
| | 后台预热（apply 后 4 s 触发 `recall.prepare()`） | 1.8–3.0 s CPU 突发 | 1.5–2.1 s | 其中模型只占 ~64 ms，其余是索引同步，见 §5 |
| | 模型缺失时 | `prepare()` 立即返回 `model-missing`，search 走纯词法 | 不变 | 不会卡住启动 |
| **sleep** | `state()` / `history(5)` | 0.45 / 0.33 ms | 不变 | Batch-3 已改为尾部读 |
| | 一次 shelve fold | 2.3 ms | 2.3 ms | 2 片、29 KB 归档 |
| **access** | `flush()`（脏时，每 2 s 最多一次） | 1.05 ms | 不变 | 不是热点 |
| **数据** | journal / index / models / sessions | 58 / 31 / 23 / 175 MB | 不变 | 见 §5：journal 无上限增长会拖慢 recall |

## 2. 根因

### 2.1 prompt section 每个模型步重算，而它内部调用 `store.state()`（320 ms/步）

- DSH 在**每个 step** 的 `preStep()` 里调用 `systemPrompt.assemble()`（`packages/core/agent-loop/src/agent.ts:300`），section 的 `text(context)` 于是每步执行一次。
- 旧 `buildPrompt()` 为了拿"当前 agent 的名字 + memory"调用 `store.state()`；而 `store.state()` 会对**每个 vault** 调 `knowledgeCount(id)`，后者 `store.entries()` 会**读取并解析全部 326 个知识文件**（`store.js:429/451/459/474`）。62 个 vault × 5 ms ≈ 300 ms。
- 结论：一次 5 步的工具回合，光 prompt 构建就烧 ~1.6 s 主线程 CPU，且是同步阻塞，表现为"回合开始前卡一下、越用越慢"。

### 2.2 面板 `/state` 与每个 `/op` 都付一次 `store.state()`，回包 134–265 KB

- `publicState()` 含 `store.state()`；`GET /state` 与每个 `/op` 响应都带上它（`index.js` 的 `registerApi`）。前端 5 s 轮询（`client.js:5683`）。
- `POST /op` 若本身返回 state（如 `op=state`），同一请求里算两遍 → 667 ms。
- payload 134 KB × 720 次/小时 ≈ 94 MB/小时/面板；JSON.parse 在浏览器侧 ~1 ms，主要成本是 IPC 与 CPU 竞争，不是解析。

### 2.3 recall 的同步钩子也会读 `store.state()`

- `recall.js` 的 `syncVectors()` 每次搜索都用 `store.state()` 算语料戳（`recall.js:608/623/635`）。在 372 ms 的热搜索里，~315 ms 来自这里。
- 会话层（transcripts）首次解析 13 个会话条目 ~690 ms；默认已不在向量源里（`vectorSources=['journal','log']`），但词法检索仍会 collect 会话层。

### 2.4 启动与预热

- `apply()` 只有 ~50 ms（createRecall/createTeam 是主要项），不是"启动慢"的主因。
- 真正的启动噪音是 apply 后 4 s 触发的 `recall.prepare()`：`warm()` 只加载模型（~150 ms），**`syncVectors(true)` 才是大头**——全量哈希 58 MB journal + 实体抽取正则 + journal 全量解析，1.5–3 s 的 CPU 突发。这一步是防"首次召回慢"的预热，但在首回合附近执行会抢主线程。

### 2.5 sleep 触发实际成本

- 三个触发（`agent/pre-step`、`agent/status=idle`、`session/event=turn/end`）在 Batch-3 之后**只排队、不折叠**：同一 session 共用一个去抖 timer（500 ms 下限），突发只跑一趟；`dispose` 清理。
- 一趟 `maybeCompact` 的空转成本（低于阈值/无会话）：**0.08–0.11 ms**（首次 1.1 ms，含建目录）；真正折叠一次 2.3 ms / 归档 29 KB。`sleep.settings()` 0.011 ms/次。
- 条件：`sleep.enabled` 且（`foldEveryTurn` 或 `tokens > keepUnder` 或 `tokens >= triggerTokens`）；否则记一条去重后的 skip。60 s sweep 对活跃会话各调一次，成本同上。
- prompt 注入与 sleep 无关：sleep 从不往 prompt 里写东西。

## 3. Top 3 热点（按对用户可感延迟的影响）

1. **每步 prompt 构建（320 ms/步 → 0.15 ms/步，已修）**
   证据：`systemPrompt.assemble()` 每步调用（DSH agent.ts:300）；section 内 `store.state()` 实测 327 ms；`store.state()` 的耗时来自 `knowledgeCount` 逐 vault 全量读知识（`store.js:451`）。
   优化：section 只读"本会话绑定/默认"的那一个 agent（`store.bindingOf` + `store.settings` + `store.resolveVault` + `store.readMemory`，合计 ~0.15 ms）。
   验证：perf 脚本 prompt 段；`node test-host.mjs` 全绿。

2. **面板 `/state` 与 `/op` 的整份 state 回包（冷 345–668 ms / 134–265 KB，已把 CPU 降为 0.85–1.6 ms）**
   证据：`publicState()` 每个请求都调 `store.state()`；5 s 轮询；`op=state` 一次请求算两遍。
   优化：`withStateCache()`——30 s TTL + **本进程所有 store 写操作后立即作废**（写内存/设置/agent/知识/binding 共 8 个 mutator 经 Proxy 拦截）。因此面板看到自己刚做的修改是即时的，只有"另一个进程改同一 root"最多滞后 30 s。
   剩余（需前端配合，见 §5）：134 KB × 720/h 的 payload 与 5 s 间隔本身。

3. **召回热路径 372 ms（→ 64 ms），其中 315 ms 是 `store.state()` 语料戳**
   证据：CPU profile 里 `readFileSync → entries → knowledgeCount → view → state ← vectorCorpusStamp/vectorEntries ← syncVectors`；会话层关掉后热搜索 27.6 ms。
   优化：缓存 store 后自动受益（recall 拿到的是同一个缓存 Proxy）。
   移交：`syncVectors` 的语料戳应该用 `knowledge 目录 mtime + registry 哈希`，而不是 `store.state()`；`extractEntities` 正则占 prepare 的 ~26%；这些在 recall.js/graph.js（3r9o 范围）。

## 4. 已落地的改动

| 文件 | 改动 | 收益（实测） |
|---|---|---|
| `index.js` | `buildPrompt()` 不再 `store.state()`，改为 `bindingOf` + `settings` + `resolveVault` + `readMemory` | prompt 构建 320 → 0.15 ms/步；结构/文案/转义/截断逻辑不变（绑定会话含 memory 与 fence 已用脚本校验） |
| `index.js` | 新增 `withStateCache()`：30 s TTL + 8 个 mutator 写后作废；`apply()` 用它包住 `createStore()` | `/state` 热 345 → 0.85 ms；`/op(state)` 668 → 1.6 ms；recall 热搜索 372 → 64 ms；prepare 2044 → 1547 ms |
| `scripts/perf-layers.mjs` | 新增分层测量脚本（data/startup/prompt/hooks/sleep/recall/client，`--json`） | 可复现本文全部数字 |
| `docs/PERF.md` | 本文 | — |

未改 `sleep.js` / `access.js`：实测已不是热点（sleep.state 0.45 ms、fold 2.3 ms；access flush 1 ms/2 s）。未改 `recall.js`/`vectors.js`/`transcripts.js`（3r9o 负责）与 `client.js`（a7ab 负责）。

## 5. 移交清单（不在本任务可改范围）

| 归属 | 问题 | 数字 | 建议 |
|---|---|---|---|
| store.js | `state()` 每个 vault 调 `knowledgeCount` → 全量读知识 | 315–330 ms，62 vault × 5 ms | 一次 `entries()` 建 `agentId→count` 表再填 view；预计 <10 ms |
| recall.js（3r9o） | `syncVectors()` 用语料戳调 `store.state()` | 热搜索 ~315 ms/次（缓存后靠 TTL 遮挡，写入后仍会付一次） | 用 knowledge 目录 mtime + registry 内容哈希；或直接用缓存长度 |
| recall.js（3r9o） | 会话层默认移出 | 首搜 -690 ms、热搜 -37 ms、首建 -1.16 s | 已默认不在 vectorSources，但 collect 仍解析；按需加载 |
| recall.js/graph.js | `extractEntities` 正则 + journal 全量解析 | prepare ~1.5–2 s 的 ~36% | 缓存 entities（随条目 mtime）、简化正则 |
| client.js（a7ab） | `/state` 134 KB × 5 s = 94 MB/h；每 op 回包 264 KB | 5 s 轮询 | 轮询用轻量视图（不含 vaults.memory 全文）或拉长到 10–15 s；op 回包按需 |
| index.js（接口层，需前端配合） | `op=state` 的响应把 state 放两处（value + state） | 264 KB/次 | 前端确认不用后，服务端对 `op=state` 去掉 `state` 字段 |
| 工程 | 每次 `/op` 响应都附 state | — | 客户端改成显式请求 `/state` 时再取 |

## 6. 局限

- 计时含磁盘缓存影响；冷/热差别已在表中分开标注。
- recall 数字基于 `~/.dsh/sessions` 的只读解析与内存副本；`prepare()` 会写 `index/vectors.json`（只写副本）。
- 面板渲染成本没有浏览器侧测量；payload/CPU 是服务端可证部分。
- 缓存 TTL 30 s：跨进程（另一个 DSH 实例改同一 root）的修改最多滞后 30 s；同进程写入即时可见（有单测/`test-host` 覆盖）。
