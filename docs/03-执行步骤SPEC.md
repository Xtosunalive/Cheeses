# cheeses 0.1 执行步骤 SPEC（模型、流程、存储、接口契约、分期与验收）

> 由 D 控台已定稿文档按 `施工归属: 执行步骤 spec`（含 `07` 第 7.1 节接口契约）同步生成；如需变更须先修改 D 控台再同步本仓。

---

# 02 领域模型与本体规范

> **上游依据**：[[产品目标定义]]（`00`）、[[需求清单]]（`01`）
> **联动验证**：[[信息架构与交互骨架]]（`02.5`）、[[业务流程]]（`03`）
> **术语单源**：全篇严格遵循 [[术语表]]。
> **阶段定位**：锁定 **`0.1` 最小元骨架（3 核心对象 + 内嵌证据）**、概念页知识粒度规范（借鉴 Matt `dictionary-of-ai-coding` 并预留 `1.0` LLM Wiki 接缝）、真身纯文本格式铁律与 `VAL-01~05` 校验规则，彻底消除双源冗余。

---

## 一、三层存储形态与四条格式铁律

### 1.1 人机双读三层形态（`0.1` 纯内存派生索引，`0.2` 升级 SQLite）

| 层次 | 物理载体 | 存放内容 | 权威地位与分期 |
| :--- | :--- | :--- | :--- |
| **1. 结构与规则层** | 本地严格 YAML<br>• `ontology/ontology.yaml`<br>• `ontology/relations.yaml`<br>• `ontology/sources.yaml`<br>• `ontology/decisions.yaml` | `spec_version`、`ontology_version`、默认领域（`0.2` 扩多域与 `rules`）、关系类型与**唯一正式关系账（含 `BROADER`）**、活跃原始文档基线哈希、人工永久驳回指纹 | **机器与结构唯一权威**（`0.1` 全量启用，位于本地目录由用户自控 Git） |
| **2. 概念内容层** | Obsidian Markdown **概念页**<br>• `concepts/<slug>.md` | 顶部 YAML frontmatter 存稳定 `id`、`domain_ids`、`name`、`aliases`、`summary`、`tags`、自由 `properties`、`certification` 与**内嵌 `evidence[]`**；正文存 **`## 要点`（结构化知识粒度）+ 自由正文区** | **人读内容权威**（与结构层通过 UUID 一一对应；**正文严禁重复抄写关系与摘录副本**） |
| **3. 派生索引层（读模型）** | **`0.1`：进程内纯内存投影**<br>**`0.2`：本机 SQLite + FTS5**（`.cheeses/read-model.sqlite`） | 列表检索缓存、`pending` 候选概念缓冲、1 跳邻域图投影、文档漂移计算态 | **非权威**（`0.1` 重启或点「重建索引」即从真身全量重建） |

### 1.2 四条格式铁律（借鉴 OpenBKN）
1. **唯一写法与单一事实源（SSOT）**：系统级保留字段只有唯一标准键名；同一业务事实只存一处（上下位唯一存 `relations.yaml` 的 `BROADER`，证据唯一内嵌在对象的 `evidence[]`）。
2. **损坏即隔离且精确报错**：概念页或 YAML 出现语法错、重复键或非法保留键时，绝不静默丢弃；标为 `invalid` 并输出**文件路径、行号与字段名**。
3. **显式规范版本（`spec_version`）**：文件必须声明 `spec_version: "1.0"`；遇不支持版本直接拒读。
4. **纯声明无脚本**：本体文件仅存数据声明，严禁夹带可执行表达式。

---

## 二、领域模型全景图（3 核心对象 + 内嵌证据 + 扩展槽位）

```mermaid
erDiagram
    SourceDocument ||--o{ Concept : "evidenced_via_embedded_evidence"
    Concept ||--o{ Relation : "source_or_target (certified_only_in_0_1)"
    Domain ||--o{ Concept : "scopes (0.1单默认域/0.2多域)"
    Rule ||--o{ Concept : "labels (0.2激活)"

    SourceDocument {
        string id PK "UUID，不可变"
        string relative_path "相对路径（排除 concepts/ 与 ontology/）"
        string title "文档标题"
        string content_hash "最近扫描 sha256"
        string acknowledged_hash "最近已核对基线哈希"
        string status "synced | drifted（缺失自动清退）"
    }

    Concept {
        string id PK "UUID，不可变"
        string[] domain_ids FK "0.1默认单主域，预留数组"
        string name "概念主名，域内唯一"
        string[] aliases "别名数组"
        string summary "一句话简介（<=140字，确认必填）"
        string[] key_points "对应正文 ## 要点（1-5条，确认与保存必填>=1条）"
        json properties "自由键值对 Record<string, scalar>"
        string[] tags "0.1扁平标签名列表"
        json evidence "内嵌来源证据数组（见 §3.1）"
        string certification "0.1单向 pending->certified（兼容 partial）"
        string format_status "valid | invalid"
        string note_path "concepts/<slug>.md"
        string lifecycle "默认 active（0.2 启用 retired）"
        int ontology_version "最近变更版本号"
    }

    Relation {
        string id PK "UUID，不可变"
        string source_id FK "起点 certified Concept ID"
        string target_id FK "终点 certified Concept ID"
        string relation_type "BROADER | DEPENDS_ON | PAIRS_WITH | CONTRASTS_WITH | RELATED_TO"
        string rationale "成立依据（必填）"
        json evidence "内嵌来源证据数组（0.1人工建关系选填，可为 []）"
        string assertion_origin "0.1仅 explicit_human（预留 explicit_wikilink / machine_inferred）"
        string certification "0.1直接 certified"
        string lifecycle "默认 active（0.2 启用 retired）"
    }

    Domain {
        string id PK "0.1预设默认主域UUID"
        string name "领域名"
        boolean ai_accessible "默认 false（1.0启用）"
    }

    Rule {
        string id PK "0.2激活，0.1仅留空数组槽"
        string name "规则名"
        string search_term "关键词条件"
    }
```

> **已明确移除的双源字段**：彻底取消 `Concept.parent_concept_id`（上下位唯一由 `Relation(BROADER)` 表达）、取消独立 `Provenance` 实体与 `provenance_ids`（改用对象内嵌 `evidence[]`）。

---

## 三、核心 3 对象、内嵌证据与知识粒度规范

### 3.1 核心 3 对象（`0.1` 冻结实现）
1. **`SourceDocument`（原始文档）**：存放在 `ontology/sources.yaml`，仅登记 `concepts/`、`ontology/` 与系统隐藏目录之外的 `.md` 文件，字段含 `id`、`relative_path`、`title`、`acknowledged_hash`、`last_scanned_at`。扫描发现磁盘缺失时**自动移出 `sources.yaml`**，状态仅保留 **`synced | drifted`** 二态。
2. **`Concept`（概念）**：
   - 未确认（`pending`）候选在确认前只驻留在纯内存派生读模型中，**绝不写入 `concepts/` 目录**；
   - 点击「确认并落盘」（`pending → certified`）或手动「+ 新建概念」后，原子生成 `concepts/<slug>.md`；
   - **内嵌来源证据 `evidence[]`**：每个元素固定为 `{ document_id, relative_path, content_hash, locator, excerpt }`（带上 `relative_path`，确保即使原文件已被自动移出 `sources.yaml`，仍能可读显示「原文件已移除」）。双链发现的候选必带至少 1 条证据，手工新建概念允许 `evidence: []`。
3. **`Relation`（关系）与无假边律**：
   - 统一存放在 `ontology/relations.yaml`，预置 `BROADER`（属于，上下位唯一事实源）、`DEPENDS_ON`（依赖）、`PAIRS_WITH`（配合使用）、`CONTRASTS_WITH`（对比）、`RELATED_TO`（一般相关）；
   - **`0.1` 唯一来源**：仅允许由用户在**已确认（`certified`）概念之间**人工「+ 新建关系」（直接为 `certified`，`rationale` 必填，`evidence[]` 选填默认 `[]`）；
   - **无假边律**：严禁因共享标签、共享自由属性或同文双链共现生成任何关系边。

### 3.2 概念页知识粒度与 Markdown 正文规范（对接 Matt 模板与 `1.0` LLM Wiki）
为防止概念退化为“只有名字和标签的空壳节点”，同时严守 SSOT（不在正文里复制关系和原文摘录）并直接兼容 `1.0` LLM Wiki：

- **最小可消费知识粒度**：一个已确认概念对人、图谱浮卡与 `1.0` MCP 可直接消费的最小单元 = **`summary`（≤140 字） + `## 要点`（1–5 条核心结论） + `relations.yaml` 显式关系 + 内嵌 `evidence[]`**。
- **概念页正文严格两段式结构**（仍是纯正 Obsidian Markdown）：
  1. **`## 要点`（结构化知识核心，必填 ≥1 条）**：1–5 条简练列表项，Web 端直接增删改并参与「确认并落盘」与「保存」的必填校验；图谱 `ActiveExpansionCard` 与概念卡片直显 `summary` + 前 3 条要点；
  2. **自由正文区（`## 说明与思考` 或自由段落，选填）**：借鉴 Matt Pocock `dictionary-of-ai-coding` 的写作规范——**平实去水分、首句直白定性、自然串联机制与真实问题症状、不强凑虚假章节、遇步骤或对比优先用表格**。`0.1` 由用户在 Obsidian 自由撰写、Web 只读预览（系统绝不干涉覆盖）；**`1.0` 由 LLM Wiki 读取该概念 `evidence[]` 指向的所有原文，按同一写作规范自动起草「要点 + 正文综述」草稿交人工确认**，结构 100% 兼容、零迁移成本。

### 3.3 辅助层与 `0.2 / 1.0` 预留槽位
- **`Domain`**：`0.1` 内置 1 个默认主领域（`ai_accessible: false`）；`0.2` 开放多域管理。
- **`Tag`**：`0.1` 为概念页内 `tags: string[]`；`0.2` 扩展独立标签表与色板。
- **`Rule`**：`0.1` 在 `ontology.yaml` 留 `rules: []` 空数组；`0.2` 激活。
- **`decisions.yaml`（永久驳回指纹）**：`0.1` 必做——写入 `{ kind: "concept", fingerprint, document_id, document_hash, rejected_at }`，确保忽略噪音词重扫与重建不复活。

---

## 四、统一校验规则（`VAL-01`–`VAL-05`）

| 编号 | 规则名称 | `0.1` 执行规则 | `0.2 / 1.0` 增强 |
| :--- | :--- | :--- | :--- |
| **VAL-01** | **同域唯一性** | 同领域内已确认概念 `name` 唯一（忽略首尾空格） | 扩展全局领域/标签/规则名唯一 |
| **VAL-02** | **无环层级校验** | `relations.yaml` 中 `relation_type == "BROADER"` 边子图严禁自指或成环（`graphology-dag` 硬拦截 `422`） | 同左 |
| **VAL-03** | **知识粒度与依据校验** | ① 概念确认落盘及已确认保存时，`summary`（≤140 字）与 `## 要点`（≥1 条）必填；② 关系 `rationale` 必填；③ 双链候选必须携带 `evidence[]`（手工概念/人工关系 `evidence[]` 选填） | 同左 |
| **VAL-04** | **合法引用与级联清理** | 新建关系时 `source_id / target_id` 必须指向存在的 `certified` 概念且非自指；扫描/重建发现因 Obsidian 删概念页产生的悬空关系时，**自动级联移除并弹提示** | `0.2` 增指向 `retired` 拦截与 `replaced_by` 引导 |
| **VAL-05** | **自由属性语法与键唯一** | YAML 语法合法、无重复键、不劫持系统保留键（`id / spec_version / name / summary / certification / evidence`） | `0.2 / 1.0` 增 `term_families` 同义词归族推荐 |

---

## 五、0.1 机器可读文件精确样板

### 5.1 `ontology/ontology.yaml`
```yaml
spec_version: "1.0"
ontology_version: 1

domains:
  - id: "d0000001-0000-4000-8000-000000000001"
    name: "默认知识域"
    description: "0.1 默认个人知识空间"
    ai_accessible: false

# 0.2 激活，0.1 保留空数组槽位
rules: []

relation_types:
  - key: "BROADER"
    display_name: "属于"
  - key: "DEPENDS_ON"
    display_name: "依赖"
  - key: "PAIRS_WITH"
    display_name: "配合使用"
  - key: "CONTRASTS_WITH"
    display_name: "对比"
  - key: "RELATED_TO"
    display_name: "一般相关"
```

### 5.2 `ontology/relations.yaml`
```yaml
spec_version: "1.0"
ontology_version: 1

relations:
  - id: "r0000001-0000-4000-8000-000000000001"
    source_id: "c0000001-0000-4000-8000-000000000001"
    target_id: "c0000002-0000-4000-8000-000000000002"
    relation_type: "DEPENDS_ON"
    rationale: "消费失败消息转入死信队列，避免阻塞主分区消费"
    assertion_origin: "explicit_human"
    certification: "certified"
    evidence: []
```

### 5.3 概念页样板：`concepts/Apache-Kafka.md`（严守 SSOT，零静态关系/摘录副本）
```markdown
---
spec_version: "1.0"
id: "c0000001-0000-4000-8000-000000000001"
domain_ids:
  - "d0000001-0000-4000-8000-000000000001"
name: "Apache Kafka"
aliases:
  - "Kafka"
summary: "基于顺序日志与分区消费组的高吞吐分布式消息系统，适合事件流与削峰填谷。"
tags:
  - "消息队列"
certification: "certified"
ontology_version: 1
properties:
  通信协议: "TCP"
  保留期: "7 天"
evidence:
  - document_id: "doc00001-0000-4000-8000-000000000001"
    relative_path: "notes/kafka.md"
    content_hash: "sha256:9f86d081884c..."
    locator: "L12"
    excerpt: "生产环境采用 [[Apache Kafka]] 搭配 [[死信队列]] 隔离消费失败的消息。"
---

# Apache Kafka

## 要点
- 高吞吐依赖磁盘顺序写与零拷贝传输，而非全靠内存缓冲
- 消费者组并发上限受分区数约束，扩缩容会触发分区再平衡
- 消息丢失风险主要来自生产者 acks 与副本同步配置，而非 Broker 本身

## 说明与思考
（自由区：Obsidian 按平实清晰规范撰写机制、排查症状或对比表；1.0 LLM Wiki 在此区起草综述草稿）
```

---

# 03 业务流程与状态机

> **上游依据**：[[产品目标定义]]（`00`）、[[需求清单]]（`01`）、[[本体设计]]（`02`）、[[信息架构与交互骨架]]（`02.5`）
> **配套文档**：[[业务架构与数据流设计]]（同属 `03`，负责组件边界与安全落盘关卡）
> **术语单源**：全篇严格遵循 [[术语表]]。
> **阶段定位**：锁定 `0.1` 端到端主闭环、极简二态/单向状态机与异常级联规则（与 `02.5` 的 3 视图核心动作严格 1:1 对齐）。

---

## 一、0.1 端到端主业务流程（6 步极简闭环）

```mermaid
flowchart TD
    S1["1. 导入笔记或点击「扫描目录」（排除 concepts/ 与 ontology/，算 sha256）"]
    S2["2. 漂移比对与自动清退（synced / drifted；缺失文档自动移出 sources.yaml；悬空关系自动级联清理）"]
    S3["3. AST 双链发现（remark 提取 [[双链]]，过滤 decisions.yaml，只产 pending 概念与内嵌证据）"]
    S4["4. 刷新纯内存派生索引（待确认队列 / 概念卡片+要点 / 1 跳只读图谱）"]
    S5["5. 用户在 3 视图操作（pending 确认并落盘/忽略；certified 保存/建关系；文档核对更新基线）"]
    S6["6. 安全落盘（路径沙箱 → 统一校验 VAL-01~05 → sha256 凭据 409 拦截 → 单文件原子写）"]

    S1 --> S2 --> S3 --> S4 --> S5
    S5 -->|"确认并落盘 / 保存 / 建关系 / 更新基线"| S6
    S5 -->|"忽略 pending 噪音词"| R1["原子写入 decisions.yaml 永久驳回指纹"]
    S6 --> S4
    R1 --> S4
```

### 各步核心职责与分期边界

| 步骤 | `0.1` 触发方式与动作 | 严格边界 | `0.2 / 1.0` 增强 |
| :--- | :--- | :--- | :--- |
| **1. 入池与目录隔离扫描** | 「+ 导入笔记」或顶栏「扫描目录」全量扫非产物目录 `.md`（**排除 `concepts/`、`ontology/`、`.git/`、`.obsidian/`、`.cheeses/`**），校验 `≤ 10 MB`，算 `sha256`；同时校验加载 `concepts/*.md` | 零业务字段门槛；不复制不覆写原文；概念页绝不登记为 `SourceDocument` | `0.2` 增 `chokidar` 实时监听与改名追踪 |
| **2. 漂移比对与级联清理** | 对比磁盘 `sha256` 与 `sources.yaml` 的 `acknowledged_hash` 标 `synced / drifted`；**缺失文件自动从 `sources.yaml` 清退并弹提示**；若 Obsidian 删了概念页，经唯一落盘通道**自动清理 `relations.yaml` 悬空关系并弹提示** | 删文档绝不硬删既有概念；单条悬空关系绝不卡死整份文件校验 | 同左 |
| **3. 双链发现** | `remark` AST 解析跳过代码块，未收录词过滤 `decisions.yaml` 后产为 `pending` 概念并附内嵌 `evidence[]` | 发现器零真身写权；**绝不按共现产待审关系**；永不自动 `certified` | `0.2` 增自动规则（`Rule`）；`1.0` 换两阶段 LLM |
| **4. 内存派生索引刷新** | 落盘或点「重建索引」时刷新**纯内存派生索引**（含关键词/标签筛选、要点摘要与无假边 1 跳邻域） | 读模型非权威，随时可清空重读真身 | `0.2` 升级为本机 `SQLite + FTS5` |
| **5. 三视图互斥交互** | 在 `02.5` 的 3 视图完成全部核心动作：`pending` 隐藏「保存」、只显「确认并落盘 / 忽略」；`certified` 只显「保存」与已确认间「+ 新建关系」 | 无多余视图与未定义按钮 | `0.2` 原地亮出筛选规则页、设置页与 `Sigma.js v3` |
| **6. 安全落盘** | 过 4 道关卡：沙箱 → `VAL-01~05`（含简介与 ≥1 条要点必填、`BROADER` 无环）→ 磁盘 `sha256` 凭据（冲突报 `409`）→ 单文件 `write-file-atomic` | 绝不覆盖 Obsidian 手改；`0.1` 不做程序自动 Git 提交 | `0.2` 增 `jsdiff` 合并抽屉、多文件回滚与异步 Git |

---

## 二、0.1 极简状态机（与 `02.5` 界面状态 1:1 对齐）

### 2.1 原始文档同步状态机（`SourceDocument.status`，极简二态）
```mermaid
stateDiagram-v2
    [*] --> synced : 导入或首次扫描建档（content_hash = acknowledged_hash）
    synced --> drifted : 再次扫描发现磁盘 sha256 变化
    drifted --> synced : 用户在文档库点击「已核对，更新基线」
    drifted --> synced : 本地改回原哈希后重扫
    synced --> [*] : 扫描发现磁盘文件缺失 → 自动移出 sources.yaml 并弹提示（不删概念）
    drifted --> [*] : 扫描发现磁盘文件缺失 → 自动移出 sources.yaml 并弹提示（不删概念）
```

### 2.2 概念认证与格式异常状态机（`Concept`，单向确认）
```mermaid
stateDiagram-v2
    [*] --> pending : 双链发现器提取新概念（仅驻留内存，不写 concepts/）
    [*] --> certified : 用户点击「+ 新建概念」（填简介与 ≥1 条要点后直接落盘）
    pending --> certified : 用户填简介与 ≥1 条要点后点击「确认并落盘」（原子生成 concepts/<slug>.md）
    pending --> rejected_fingerprint : 用户点击「忽略」（原子写入 decisions.yaml 永久防复活）
    certified --> [*] : 用户在 Obsidian 删除概念页后点击「扫描目录 / 重建索引」（自动级联清悬空关系）
```
- **叠加格式状态 `format_status`（`valid | invalid`）**：扫描或重载概念页时，若 Obsidian 手改导致 YAML 语法损坏或重复键（`EC-04`），独立标为 `invalid` 并在概念库「格式异常」页签精确报错「文件路径 + 行号 + 键名」，只读禁止盲覆盖，修好后重扫自动恢复 `valid`。
- **关于关系状态**：`0.1` 关系仅由用户在已确认概念间人工「+ 新建关系」，落盘即 `certified`，不存在 `pending` 待审关系；删除关系点击「删」或随概念页删除自动级联清理。

---

## 三、核心异常与恢复子流程

1. **原文改动核对闭环（剧本 3）**：在 Obsidian 改文保存 → 点「扫描目录」→ 文档库勾选「仅看有改动」→ 查看提示与关联概念 → 点「已核对，更新基线」更新 `acknowledged_hash` → 再扫不再重复提示。
2. **删文自动清退、删概念级联清理与重建防复活闭环（剧本 4）**：
   - 本地删原始笔记点「扫描目录」→ 自动从 `sources.yaml` 清退并弹提示条，既有概念保留且内嵌 `evidence[].relative_path` 标注「原文件已移除」，若全部出处均已移除则提示「已无来源文档，保留为独立概念」；
   - 在 Obsidian 删概念页点「扫描目录」或「重建索引」→ 卸载该概念，并经安全落盘通道自动清理 `relations.yaml` 中指向该概念 ID 的悬空关系并弹提示；
   - 点「重建索引」清空内存重读真身，`decisions.yaml` 永久驳回指纹确保已忽略噪音词绝不复活。
3. **Obsidian 并发手改 `409` 硬拦截闭环（剧本 5）**：Web 加载已确认概念页时记录磁盘 `file_sha256`；点「保存」时服务端重算磁盘 `sha256`，失配即硬拦截返回 `409`（附 `ours / theirs` 文本供 `0.2` 接 `jsdiff`），`0.1` 前端弹窗让用户选择「重新加载磁盘最新（放弃本次网页修改）」或「取消」，**绝不覆写磁盘手改**。

---

## 四、默认查询不变量表（安全底线）

| 数据状态 | 概念库（总览 / 已确认） | 图谱视图（全已确认） | 概念库「待确认 / 格式异常」 | 1.0 AI / MCP（预留） |
| :--- | :--- | :--- | :--- | :--- |
| **`certified` + `valid`** | **显示（含简介与前 3 条要点）** | **显示（浮卡直显简介与要点）** | — | 返回 `summary + 要点 + 关系 + 证据`（限 `ai_accessible=true`） |
| **`pending`（纯内存）** | 切到「全部 / 待确认」可见 | **不显示**（不可建关系） | **待确认页签高亮** | **不可见** |
| **`rejected`（在 `decisions.yaml`）** | **不显示** | **不显示** | **不显示**（重扫不复活） | **不可见** |
| **`format_status = invalid`** | 标红徽章、只读报错 | 不参与图谱渲染 | **格式异常页签置顶定位** | **不可见** |
| **文档 `drifted`** | 关联概念出处附改动提示 | 出处跳转提示 | 文档库「仅看有改动」高亮 | 附原文改动警告 |

---

# 03 业务架构与数据流设计

> **上游依据**：[[产品目标定义]]（`00`）、[[需求清单]]（`01`）、[[本体设计]]（`02`）、[[信息架构与交互骨架]]（`02.5`）
> **配套文档**：[[业务流程]]
> **术语单源**：全篇严格遵循 [[术语表]]。
> **阶段定位**：定义 `0.1` 五大业务组件边界、目录隔离规则、三区单向数据流与极简 4 道写入安全关卡，以及向 `0.2` 平滑升级的接缝。

---

## 一、四条不可破坏的业务架构铁律

1. **铁律一：发现器零真身直写权，`pending` 不进 `concepts/` 目录**
   - 发现器对原文与真身目录只有只读权限，`0.1` 只产出带内嵌 `evidence[]` 的 `pending` 概念（驻留纯内存，绝不产共现待审关系），必须经用户填简介与 ≥1 条要点并点击「确认并落盘」过统一校验后才写入真身区。
2. **铁律二：全系统内部写真身必须经唯一「统一校验与安全落盘」通道**
   - 导入登记、自动清退缺失文档、更新基线、确认落盘概念、保存已确认概念、新建/删除/级联清理关系、写入驳回指纹全部汇入唯一写通道；Obsidian 外部修改概念页属于外部变更输入，扫描或重载时必须过统一校验。
3. **铁律三：原始文档只读纳管，且与产物目录严格隔离**
   - 扫描入池**仅收录 `concepts/`、`ontology/`、`.git/`、`.obsidian/`、`.cheeses/` 之外的 `.md` 文件**；日常不复制不覆写原文；删文件时自动清退活跃 `sources.yaml` 且绝不硬删既有概念。
4. **铁律四：单一事实源（SSOT）零冗余**
   - 上下位层级唯一存 `relations.yaml`（`BROADER`）；来源证据唯一内嵌在概念页 frontmatter 与关系条目 `evidence[]` 中；概念页正文只存 `## 要点` 与自由正文区，绝不抄写静态关系/摘录副本。

---

## 二、0.1 全景业务架构与数据流图

```mermaid
flowchart LR
    subgraph UserSide["① 用户双端入口"]
        Obs["Obsidian（写原文 / 改或删概念页 / 0.1 自控 Git）"]
        Web["cheeses Web 工作台（0.1: 概念库 / 图谱 / 文档库）"]
    end

    subgraph Zone1["② 原始文档区（排除 concepts/ 与 ontology/，只读纳管）"]
        Docs["本地 Markdown 笔记文件"]
    end

    subgraph CoreServices["0.1 业务核心组件层"]
        Ingest["1. 入池与扫描服务（目录隔离扫盘 / sha256 漂移 / 缺失自动清退）"]
        Disc["2. 可替换发现器（0.1 remark AST 双链，只产 pending 概念）"]
        Validator["3. 统一校验门（VAL-01~05 / 要点必填 / BROADER 无环）"]
        Writer["4. 安全落盘服务（4 关单文件原子写 / 悬空关系级联清理）"]
        Projector["5. 派生索引与查询服务（0.1 纯内存投影）"]
    end

    subgraph Zone2["③ 正式真身区（唯一权威纯文本）"]
        MetaFiles["ontology.yaml / relations.yaml / sources.yaml / decisions.yaml"]
        NoteFiles["concepts/*.md（frontmatter 内嵌 evidence[] + ## 要点 + 自由正文）"]
    end

    subgraph Zone3["④ 派生读模型（0.1 纯内存，随时清空重建）"]
        ReadStore["内存概念卡片+要点 / 关键词筛选 / 1 跳只读图 / pending 缓冲 / 漂移态"]
    end

    Obs -->|"直接编辑或删除原文"| Docs
    Obs -->|"外部手改或删除概念页"| NoteFiles
    Web -->|"导入 / 扫描目录 / 核对基线"| Ingest
    Web -->|"确认落盘 / 保存 / 建关系 / 忽略"| Validator
    Web <-->|"只读查询 / 重建索引 / 图谱"| Projector

    Ingest -->|"只读计算 sha256"| Docs
    Ingest -->|"登记 / 自动清退 / 更新基线命令"| Validator
    Ingest -->|"触发双链发现"| Disc

    Disc -->|"只读原文与真身快照"| Docs
    Disc -->|"过滤 decisions.yaml 指纹"| MetaFiles
    Disc -->|"输出 pending 概念+内嵌证据"| Projector

    Validator -->|"校验通过：4 关原子落盘"| Writer
    Writer --> MetaFiles
    Writer --> NoteFiles

    MetaFiles -->|"单向加载（发现悬空关系转交 Writer 级联清理）"| Projector
    NoteFiles -->|"重载校验（非法标 invalid）"| Validator
    Validator -->|"校验结果投影"| Projector
    Projector --> ReadStore
```

---

## 三、五大核心组件与职责边界

| 组件 | 0.1 职责 | 权限边界 | `0.2 / 1.0` 升级接缝 |
| :--- | :--- | :--- | :--- |
| **1. 入池与扫描服务** | 响应「+ 导入笔记」与「扫描目录」，仅扫非产物 `.md` 比对 `sha256`，缺失文件提交自动清退命令 | 对原文只读；**严禁直接写 `sources.yaml`** | `0.2` 挂接 `chokidar` 监听与改名追踪 |
| **2. 可替换发现器** | 实现 `DiscovererPort`：`0.1` 用 `remark` AST 提取 `[[双链]]` 与精确别名，过滤 `decisions.yaml`，只产 `pending` 概念 | **零磁盘写权限**；零联网；不产共现关系 | `0.2` 增 `Rule` 引擎；`1.0` 换两阶段 LLM |
| **3. 统一校验服务** | 执行 `spec_version`、唯一系统键、`VAL-01~05`（含简介与 ≥1 条要点必填、`BROADER` 无环、自由属性键唯一） | 不直接写盘；报错精确到文件/行号/键名 | `0.2` 增 `retired` 拦截；`1.0` 增目录对照校验门 |
| **4. 安全落盘服务** | **唯一真身写入者**（含 `sources.yaml` 自动清退与 `relations.yaml` 悬空级联清理）：验 `sha256` 凭据 + 单文件 `write-file-atomic` | 冲突必报 `409` 绝不覆盖 | `0.2` 增 `jsdiff` 合并、多文件回滚、异步 Git 与 `audit.jsonl` |
| **5. 派生索引与查询服务** | 实现 `ReadModelStore`：`0.1` 为**纯内存索引**（支持「重建索引」全量重载、关键词/标签筛选、要点摘要与无假边 1 跳图） | 非权威；默认隐藏 `pending / rejected / invalid` | `0.2` 换为 `SQLite + FTS5` 与 `Sigma.js v3` 投影 |

---

## 四、写路径安全关卡（`0.1` 精简 4 关 → `0.2` 扩展 6 关）

### 4.1 `0.1` 必经 4 道安全关卡
1. **关卡 1（配置与路径沙箱）**：启动校验 `CHEESES_LIBRARY_DIR`（缺失 fail-closed）；每次读写 `realpath` 校验防越界（`403`）；导入原文额外校验不可落入 `concepts/` 或 `ontology/`；
2. **关卡 2（统一校验门）**：`spec_version` + 唯一系统键 + `VAL-01~05`（简介与 ≥1 条要点必填、`BROADER` 无环、关系仅连已确认概念、自由属性键唯一，违规报 `422`）；
3. **关卡 3（磁盘 `sha256` 凭据冲突拦截与串行现读现写）**：**更新既有概念页（`PATCH /api/concepts/:id`）**前强制比对磁盘最新哈希，若已被 Obsidian 改动硬拦截报 **`409`**（附 `ours / theirs` 文本供 `0.2` 接 `jsdiff`）；其余机器账本写入（`relations.yaml / sources.yaml / decisions.yaml`）与全量扫盘均在 `CommandService` 串行队列内现读磁盘最新状态后单次批量原子写；
4. **关卡 4（单文件原子写 + 刷新内存索引）**：`write-file-atomic`（`tmp + rename`）落盘，随即刷新纯内存派生索引。

### 4.2 `0.2` 在此基础上追加的 2 道关卡（`0.1` 不实现）
5. **关卡 5（多文件 `.tmp` 事务回滚 + SQLite 单事务刷新）**；
6. **关卡 6（异步防风暴 `simple-git` 提交与 `audit.jsonl` 追加）**。

### 4.3 Obsidian 外部编辑概念页规则（`EC-04`）
- **`## 要点` 与自由正文区**：扫描/重载时读取用户手改的 `## 要点`（为空则提示补齐但不覆盖文件），自由正文区无条件尊重手改、绝不干涉。
- **顶部 YAML**：重载过统一校验——合法即同步；损坏或重复键标为 `invalid` 并精确指出文件、行号与键名，绝不静默覆盖。

---

# 06 数据结构与存储规范

> **上游依据**：[[本体设计]]（`02`）、[[业务流程]] 与 [[业务架构与数据流设计]]（`03`）、[[系统架构图]]（`04`）、[[技术选型]] 与 [[技术职责]]（`05`）
> **术语单源**：全篇严格遵循 [[术语表]]。
> **设计铁律**：本地纯文本真身（4 个 YAML + `concepts/*.md`）是**唯一权威**；`0.1` 派生索引完全驻留**纯内存**（零 SQLite 表、零 `.cheeses/` 持久化依赖），`0.2` 再原地升级为本机 SQLite + FTS5。

---

## 一、0.1 本地知识库物理目录布局（严格目录隔离）

```text
<CHEESES_LIBRARY_DIR>/                       # 本地知识库根目录（缺失即 fail-closed 停机）
├── .git/                                    # （可选）用户自控的本地 Git 仓库，0.1 程序不自动 commit
├── .obsidian/                               # Obsidian 配置目录（扫描严格排除）
├── ontology/                                # 【区 2A：结构与裁决真身区】唯一权威，扫描排除
│   ├── ontology.yaml                        # spec_version / ontology_version / domains / rules:[] / relation_types
│   ├── relations.yaml                       # 唯一正式关系账（含 BROADER 上下位与语义关系）
│   ├── sources.yaml                         # 活跃原始文档基线表（唯一写主责：Command）
│   └── decisions.yaml                       # 人工永久驳回指纹表
├── concepts/                                # 【区 2B：概念内容层真身区】Obsidian 原生可见，扫描排除入原始文档
│   └── Apache-Kafka.md                      # 概念页（顶部 YAML frontmatter + ## 要点 + 自由正文区）
└── <用户任意原有文档目录>/                    # 【区 1：原始文档区】原地只读纳管，零复制零覆写
    └── **/*.md                              # 仅收录非产物、非隐藏目录下的 .md 文件
```

- **路径沙箱规则**：所有读写经 `realpath` 核验必须位于 `CHEESES_LIBRARY_DIR` 根目录前缀下；`concepts/<slug>.md` 生成文件名时清理跨平台非法字符，主键永远是 frontmatter 中的不可变 UUID `id`。
- **目录排除清单（`EC-05`）**：原始文档登记与扫描一律排除 `concepts/`、`ontology/`、`.git/`、`.obsidian/`、`.cheeses/` 及任意以 `.` 开头的隐藏目录。

---

## 二、真身区 5 类文件精确规范（唯一权威）

所有 YAML 文件与概念页 frontmatter 必须声明 `spec_version: "1.0"`，由 `eemeli/yaml`（开启 `uniqueKeys: true` 精确捕获重复键与行号）+ `Zod.strict()` 严格解析。

### 2.1 `ontology/ontology.yaml`
```yaml
spec_version: "1.0"
ontology_version: 1

domains:
  - id: "d0000001-0000-4000-8000-000000000001"
    name: "默认知识域"
    description: "0.1 默认个人知识空间"
    ai_accessible: false

rules: []   # 0.2 激活，0.1 固定留空数组

relation_types:
  - key: "BROADER"
    display_name: "属于"
  - key: "DEPENDS_ON"
    display_name: "依赖"
  - key: "PAIRS_WITH"
    display_name: "配合使用"
  - key: "CONTRASTS_WITH"
    display_name: "对比"
  - key: "RELATED_TO"
    display_name: "一般相关"
```

### 2.2 `ontology/relations.yaml`（上下位与语义关系的唯一事实源）
```yaml
spec_version: "1.0"
ontology_version: 1

relations:
  - id: "rel00001-0000-4000-8000-000000000001"
    source_id: "c0000001-0000-4000-8000-000000000001"   # 必须为已确认 Concept UUID
    target_id: "c0000002-0000-4000-8000-000000000002"   # 必须为已确认 Concept UUID
    relation_type: "DEPENDS_ON"                         # BROADER | DEPENDS_ON | PAIRS_WITH | CONTRASTS_WITH | RELATED_TO
    rationale: "消费失败消息转入死信队列，避免阻塞主分区消费"
    assertion_origin: "explicit_human"                  # 0.1 仅 explicit_human（预留 explicit_wikilink / machine_inferred）
    certification: "certified"
    evidence: []                                        # 0.1 人工新建关系选填（可为 []）
    ontology_version: 1
    created_at: "2026-12-02T12:00:00Z"
```

### 2.3 `ontology/sources.yaml`（活跃原始文档基线表）
```yaml
spec_version: "1.0"

documents:
  - id: "doc00001-0000-4000-8000-000000000001"
    relative_path: "notes/kafka.md"
    title: "Kafka 实践笔记"
    acknowledged_hash: "sha256:9f86d081884c7d659a2feaa0c55ad015..."
    ingested_at: "2026-12-02T12:00:00Z"
    acknowledged_at: "2026-12-02T12:00:00Z"
```
- 磁盘文件缺失时，扫描流程通过 `Command` **自动从 `documents[]` 移除对应条目**（不保留 `removed` 状态）。

### 2.4 `ontology/decisions.yaml`（永久驳回指纹精确规范）
```yaml
spec_version: "1.0"

decisions:
  - kind: "concept"
    fingerprint: "concept:测试噪音词"
    document_id: "doc00001-0000-4000-8000-000000000001"
    document_hash: "sha256:9f86d081884c7d659a2feaa0c55ad015..."
    rejected_at: "2026-12-02T12:05:00Z"
```

**指纹生成与抑制判定硬规则（零歧义）**：
1. **统一词形规范化函数**：
   ```ts
   normalizeTerm(raw: string): string =>
     raw.trim().replace(/\s+/g, " ").toLowerCase().normalize("NFKC")
   ```
2. **指纹格式**：`fingerprint = "concept:" + normalizeTerm(termName)`。
3. **抑制判定**：扫描文档 `D`（当前哈希 `H`）抽出未收录词 `W` 时，仅当 `decisions.yaml` 中存在条目同时满足：
   `entry.kind === "concept" && entry.fingerprint === ("concept:" + normalizeTerm(W)) && entry.document_id === D.id && entry.document_hash === H`
   才抑制该词、不产出 `pending` 概念。
4. **行为保障**：同一篇笔记的其他新词不受影响；原文未变时无论重扫或重建索引均永不复活；原文哈希变化或新笔记再次提及同一词时允许重新提示（精准满足 `AC-R4-01`）。

### 2.5 `concepts/<slug>.md`（概念页格式与 `## 要点` 区块级替换硬规则）

```markdown
---
spec_version: "1.0"
id: "c0000001-0000-4000-8000-000000000001"
domain_ids:
  - "d0000001-0000-4000-8000-000000000001"
name: "Apache Kafka"
aliases:
  - "Kafka"
summary: "基于顺序日志与分区消费组的高吞吐分布式消息系统，适合事件流与削峰填谷。"
tags:
  - "消息队列"
certification: "certified"
ontology_version: 1
properties:
  通信协议: "TCP"
  保留期: "7 天"
evidence:
  - document_id: "doc00001-0000-4000-8000-000000000001"
    relative_path: "notes/kafka.md"
    content_hash: "sha256:9f86d081884c7d659a2feaa0c55ad015..."
    locator: "L12"
    excerpt: "生产环境采用 [[Apache Kafka]] 搭配 [[死信队列]] 隔离消费失败的消息。"
---

# Apache Kafka

## 要点
- 高吞吐依赖磁盘顺序写与零拷贝传输，而非全靠内存缓冲
- 消费者组并发上限受分区数约束，扩缩容会触发分区再平衡

## 说明与思考
（自由正文区：Obsidian 按 Matt 平实规范撰写；系统永不干涉或覆写此区字节）
```

**`## 要点` 区块级替换硬规则（409 之外的第二道防覆盖防线）**：
1. **接口载荷隔离**：前端保存已确认概念时**绝不回传自由正文区文本**，只提交结构化字段与 `key_points: string[]`（1–5 条，必填 ≥1 条）。
2. **三段切分与代码块免疫**：`block-patcher` 将概念页切为 `Frontmatter` + `## 要点段` + `其余正文段`。扫描正文查找标题时**跳过围栏代码块**（```` ``` ```` / `~~~`），定位第一个匹配 `/^##\s+要点\s*$/` 的行作为起止起点，直到**下一个一级或二级标题 `/^#{1,2}\s+/` 之前**（或文件末尾）作为终点。
3. **精准替换、原字节保留**：
   - 若已存在 `## 要点` 块：仅替换该起止区间为新的 `- <point>` 列表，**区块前后的所有字节（包含 `## 说明与思考`、用户自定义标题、空行与换行风格）原样保留**；
   - 若用户在 Obsidian 删掉了 `## 要点` 标题：在 `# <概念名>` 行之后、原有其余正文之前安全插入新 `## 要点` 块，**绝不清空其余正文**。
4. **单测必验**：必须配专项单元测试验证“Web 修改要点保存后，自由正文区（含代码块内假 `## 要点` 字样、表格与自定义章节）逐字节完全不变”。

---

## 三、`ontology_version` 递增时机与无事务自愈规则

1. **递增时机（仅正式本体知识变更 `+1`）**：
   - **触发 `+1`（4 类）**：① 确认并落盘概念（`pending → certified`）；② 手动 `+ 新建概念`；③ 保存已确认概念；④ 新建、删除或自动级联清理关系（`relations.yaml`）。
   - **不触发 `+1`**：登记原始文档、扫描目录、更新基线、缺失文档自动清退（`sources.yaml`）、忽略噪音词（`decisions.yaml`）、重建内存索引。
2. **0.1 单文件原子写下的无事务自愈**：
   - 写操作先用 `write-file-atomic` 落盘目标概念页或 `relations.yaml`（携带新版本号 `currentVersion + 1`），成功后再原子更新 `ontology.yaml` 的 `ontology_version`；
   - 启动或点「重建索引」加载真身时，内存中的当前版本号取 `max(ontology.yaml, 所有概念页, relations.yaml)` 自动自愈，无需引入多文件事务回滚复杂性。

---

## 四、0.1 纯内存 `ReadModelStore` 结构与 `0.2` SQLite 升级位

`0.1` 进程内派生索引由 `MemoryReadModelStore` 维护以下 5 个内存集合，全部可经 `rebuildFromDisk()` 毫秒级清空重算：

| 内存集合 | 类型摘要 | 用途 |
| :--- | :--- | :--- |
| `documentsById` | `Map<string, RuntimeDocument>` | 活跃原始文档列表、当前磁盘 `sha256`、`syncState: "synced" \| "drifted"`、只读预览与 AST `wikilinks[]` |
| `conceptsById` | `Map<string, RuntimeConcept>` | 已落盘概念（含 `file_sha256`、`key_points[]`、`free_body_readonly`、`format_status: "valid" \| "invalid"`、`format_error`） |
| `pendingConcepts` | `Map<string, PendingConcept>` | AST 双链发现且未被 `decisions.yaml` 抑制的待确认候选（附 `evidence[]`，仅驻留内存，键为 `normalizeTerm(name)`） |
| `relationsById` | `Map<string, RuntimeRelation>` | `relations.yaml` 中的已确认显式关系（启动/重建时自动检测并级联清理悬空边） |
| `meta` | `{ libraryDirName, currentOntologyVersion, lastScannedAt, loadError }` | 库健康状态与反假零错误态（目录不可读时置 `loadError`，绝不伪装为空库） |

> **`0.2` 演进说明**：当笔记规模超过 `300–1,000` 篇时，只需新增 `SqliteFtsReadModelStore` 实现同一 `ReadModelStore` 接口（持久化 10 表 + FTS5 + `audit.jsonl`），上述真身 YAML 与 `concepts/*.md` 文件格式 **100% 零迁移**。

---

# 07 接口契约与视觉规范

> **上游依据**：[[需求清单]]（`01`）、[[本体设计]]（`02`）、[[信息架构与交互骨架]]（`02.5`）、[[业务流程]] 与 [[业务架构与数据流设计]]（`03`）、[[系统架构图]]（`04`）、[[技术选型]]（`05`）、[[数据结构]]（`06`）
> **术语单源**：全篇严格遵循 [[术语表]]。
> **文档职责（严格分层）**：
> - **第一部分（`7.1` 接口契约）**：定义 `0.1` 全部 HTTP API、写命令边界与统一错误信封（归「执行步骤 spec」使用）；
> - **第二部分（`7.2` 视觉工艺规范）**：只写给真实 `Ant Design 6（antd + @ant-design/icons）` 组件库的主题、排版与交互约束，**不再手绘百 KB 模拟 HTML 原型**；前端落地后由浏览器截图实测验收。

---

## 第一部分（7.1）：0.1 HTTP 接口契约与错误信封

### 1.1 核心写接口与扫盘接口（全部经 `Command` 4 道安全关卡）

| 路由 | 对应 `02.5` 动作 | 请求载荷（Zod 校验） | 核心语义与硬边界 | 返回凭证 |
| :--- | :--- | :--- | :--- | :--- |
| **`POST /api/documents/register`** | 文档库 `+ 导入笔记` | `{ relative_path: string }` | **只登记库内已存在 `.md` 的相对路径与 `sha256`，绝不接收文件上传流、绝不复制原文**；`realpath` 沙箱校验且排除 `concepts/ / ontology/ / .*`；超 10 MB 报 `413`；幂等登记 `sources.yaml` 并对该单篇执行一次 AST 发现 | `{ document, newly_discovered_pending_count }` |
| **`POST /api/library/scan`** | 顶栏 `扫描目录` | 无 | 扫描全库非产物 `.md`（共用 `register` 底层函数）比对 `sha256` 标 `synced/drifted`；**同哈希移动/改名保留原 UUID 并更新路径，真正缺失的普通文档自动从 `sources.yaml` 清退**；重载校验 `concepts/*.md` 标 `valid/invalid` 并识别被删概念页（与普通文档分开汇报）；**悬空关系自动级联清理**；跑 AST 双链发现并过滤 `decisions.yaml` | `{ scanned_docs, drifted_count, auto_removed_docs[], auto_removed_concepts[], auto_moved_docs[], auto_cleaned_relations[], invalid_concepts[], pending_count }` |
| **`POST /api/library/rebuild-index`** | 顶栏 `重建索引` | 无 | 清空 `MemoryReadModelStore`，从真身 YAML + `concepts/*.md` 全量重载（同步汇报已移除概念页、清理悬空关系并重跑双链候选内存缓冲） | `{ concepts_count, relations_count, documents_count, auto_removed_concepts[], auto_cleaned_relations[], ontology_version }` |
| **`POST /api/documents/:id/acknowledge`** | 文档库 `已核对，更新基线` | 无 | 将 `sources.yaml` 中该文档 `acknowledged_hash` 更新为当前磁盘 `sha256`，状态 `drifted → synced` | `{ document }` |
| **`POST /api/concepts/confirm`** | 概念库（`pending`）`确认并落盘` | `{ pending_key, name, aliases?, summary, key_points, tags?, properties? }` | 单向 `pending → certified`；**`summary`（≤140 字）与 `key_points`（≥1 条）必填**；校验同域唯一与属性键唯一（`422`）；原子生成 `concepts/<slug>.md`（内嵌 `evidence[]` + `## 要点`），`ontology_version + 1` | `{ concept, file_sha256, ontology_version }` |
| **`POST /api/concepts/reject`** | 概念库/文档库（`pending`）`忽略` | `{ pending_key }` | 将 `pending` 对应的 `{ kind: "concept", fingerprint, document_id, document_hash }` 原子写入 `decisions.yaml`；**仅允许针对 `pending` 项调用** | `{ rejected: true }` |
| **`POST /api/concepts`** | 概念库 `+ 新建概念` / 文档划词 `新建概念 / 另建` | `{ name, aliases?, summary, key_points, tags?, properties?, evidence? }` | 直接创建 `certified` 概念页（支持划词可选绑定 `evidence[]`，不改写原始 `.md`），`summary` 与 `key_points`（≥1 条）必填；`ontology_version + 1` | `{ concept, file_sha256, ontology_version }` |
| **`PATCH /api/concepts/:id`** | 概念库（`certified`）`保存` / 文档划词 `关联已有` | `{ name, aliases?, summary, key_points, tags?, properties?, append_evidence?, expected_file_sha256 }` | **严禁传自由正文区文本**；先验磁盘 `expected_file_sha256`（失配报 **`409`** 附 `ours / theirs`）；支持划词追加 `append_evidence`（幂等去重，不改写原始 `.md`）；校验 `summary`、≥1 条 `key_points` 与属性键唯一（`422`）；通过 `block-patcher` **仅更新 frontmatter 与 `## 要点` 区块，自由正文逐字节不动**；`ontology_version + 1` | `{ concept, file_sha256, ontology_version }` |
| **`POST /api/relations`** | 概念库（`certified`）`+ 新建关系` | `{ source_id, target_id, relation_type, rationale, evidence? }` | 端点必须均为存在的 `certified` 概念且非自指；`rationale` 必填；若 `relation_type === "BROADER"` 跑 `graphology-dag` 判环（成环报 `422`）；原子写 `relations.yaml`，`ontology_version + 1` | `{ relation, ontology_version }` |
| **`DELETE /api/relations/:id`** | 概念库（`certified`）`删`关系 | 无 | 从 `relations.yaml` 原子移除该条关系，`ontology_version + 1` | `{ deleted: true, ontology_version }` |

### 1.2 只读查询接口（经 `Query` 强制执行默认不变量）
- **`GET /api/system/status`**：返回 `{ library_name, ontology_version, last_scanned_at, counts: { docs, drifted_docs, concepts, pending_concepts, invalid_concepts, relations }, load_error }`（严禁暴露本机绝对路径；`load_error` 非空时前端显红框报错不伪装空库）。
- **`GET /api/concepts?status=all|pending|certified|invalid&tag=&q=`**：返回概念卡片列表（含 `summary`、前 3 条 `key_points`、标签、属性数/关系数/出处数）。
- **`GET /api/concepts/:id`**：返回已确认概念详情（含 `file_sha256`、`key_points`、只读 `free_body_markdown`、显式关联关系、内嵌 `evidence[]` 及每条证据对应的原文件是否存在标记）；`pending` 详情走 `GET /api/concepts/pending/:pending_key`。
- **`GET /api/documents?drifted_only=false&q=`** & **`GET /api/documents/:id`**：返回目录树、总览列表、单文档只读原文（附 `[[双链]]` 坐标、YAML/行内 `#tag` 原文标签 `source_tags[]`）与本文提及/划词关联的概念列表。
- **`GET /api/graph?center_id=&relation_type=`**：返回 `{ nodes, edges }`（**仅含已确认概念与 `relations.yaml` 显式关系，零假边**；节点携带 `summary`、前 3 条 `key_points`、`properties`、`evidence_count` 与 `first_evidence?` 供图谱 `ActiveExpansionCard` 直显与原文直达）。

### 1.3 统一错误信封（`4xx / 5xx`）
```json
{
  "ok": false,
  "error": {
    "code": "CONFLICT_DISK_MODIFIED",
    "message": "概念页在磁盘上已被外部修改，已拦截保存以防覆盖手改内容。",
    "details": [{ "file": "concepts/Apache-Kafka.md", "expected_sha256": "...", "actual_sha256": "..." }],
    "remediation": "请重新加载磁盘最新版本后重试。"
  }
}
```
标准状态码：`403`（路径越界或落入产物目录）、`404`（对象不存在）、`409`（`sha256` 并发手改冲突，附 `ours / theirs` 文本）、`413`（文档超 10 MB）、`422`（`VAL-01~05` 校验失败，附文件/行号/字段）。

---

---

# 09 开发阶段拆分与代码量预算

> **上游依据**：[[需求清单]]（`01`）、[[信息架构与交互骨架]]（`02.5`）、[[系统架构图]]（`04`）、[[技术选型]]（`05`）、[[数据结构]]（`06`）、[[界面与交互设计]]（`07`）
> **术语单源**：全篇严格遵循 [[术语表]]。
> **核心策略**：`0.1` 极致聚焦最小元骨架，压薄为 **4 个可并行验收阶段（`M0`–`M3`，总业务源码约 `2,650–3,600` 行，与记账案例同量级）**；所有治理增强与 AI 能力分别归入 **`0.2`（`M4`–`M7`）** 与 **`1.0`（`M8`–`M11`）**。

---

## 一、`0.1（最小闭环 Demo）`：4 个轻量化阶段（`M0`–`M3`）

| 开发阶段 | 主要任务 | 完成标志 | 明确不做 | 预计代码量（业务 / 测试） | 依赖与并行策略 |
| :--- | :--- | :--- | :--- | :---: | :--- |
| **M0：共享契约、安全底座与真身核心引擎**（地基 `A0`） | `pnpm` Monorepo（`shared / server / web`）+ `Biome / Vitest`；`shared` 3 对象 Zod 契约与 `normalizeTerm`；启动 fail-closed + `realpath` 沙箱；`Loader`（`eemeli/yaml` 行号报错）+ `block-patcher`（`## 要点` 区块级替换）+ `VAL-01~05`（`graphology-dag` 判 `BROADER` 无环）+ `Command`（4 关单文件原子写、`409`、版本自愈）+ `MemoryReadModelStore` | `pnpm test` 全绿；缺配置拒启；区块级替换保护自由正文逐字节不变；坏 YAML 精准报行号；`409` 与成环硬拦截全绿 | 不装 SQLite / chokidar / simple-git / Sigma；不做前端页面 | `800–1,100` / `500–700` | 无（先跑通锁契约） |
| **M1：扫描、双链发现与 HTTP API 网关**（后端 `A1`） | `POST /api/documents/register`（纯登记不复制）+ `POST /api/library/scan`（目录隔离、缺失自动清退、悬空关系级联清理）+ `POST /api/library/rebuild-index`；`remark` AST 双链发现器（跳过代码块、只产 `pending` 概念与内嵌 `evidence[]`、`decisions.yaml` 精确指纹抑制）；全部 `07` 读写路由与 `Hono RPC AppType` 导出 | 全部接口无端口契约测试全绿；概念页不被扫成原始文档；驳回重扫重建不复活；删概念页自动清悬空关系 | 不做 `Rule` 规则引擎、不做实时监听、不做自动 Git | `650–900` / `500–700` | 依赖 M0（可与 M2/M3 并行） |
| **M2：对齐 `auto-ontology` 的 3 视图 Web 工作台**（前端 `A2`） | `Ant Design 6（antd + @ant-design/icons）` 单源主题 + 6 共享壳组件；**概念库**（卡片流↔详情态 A/B 严格互斥按钮、`## 要点` 增删改、自由属性、`409` 弹窗、格式异常红框）；**文档库**（`BackPanelLayout` 目录树↔总览表/单页、8 色概念高亮、划词侧边浮条与非阻塞抽屉、更新基线）；**图谱**（轻量 SVG 1 跳只读画布 + `ActiveExpansionCard` 直显简介与要点，零假边）；空库双引导与自动清理提示条 | 浏览器真实走通 3 视图与全套交互动作；截图核验 Ant Design 6 浅/深主题、`12/14/18px`、统一 `[↗ Obsidian]` 跳转、0 中点、0 左侧彩条 | 不做独立筛选规则页/设置页（含多知识域选择）、不做 `Sigma.js v3`、不做 `jsdiff` 合并抽屉 | `1,100–1,450` / `200–350` | 依赖 M0（可与 M1/M3 并行） |
| **M3：全部黄金剧本 E2E 与独立红队验收**（测试 `A3`） | 独立测试 Agent 基于 `os.tmpdir()` 脱敏 3 篇笔记夹具，编写接口级 + Playwright 浏览器级 E2E 套件，逐条实跑 **[[需求清单]] 全部黄金剧本** 与全部 `AC-* / EC-01~08`；编排者另起隔离实例复跑两遍并**真机浏览器截图走查** | 全部黄金剧本与全部 `AC/EC` 连续两遍全绿；截图确认图谱浮卡直显要点、无假边、无布局错乱；列出未验项（如有） | 不夹带 0.2/1.0 功能 | `100–150` / `500–700` | 依赖 M0（与 M1/M2 并行写用例，集齐后联跑） |

- **`0.1` 总预算**：业务源码约 **`2,650–3,600` 行**，测试约 **`1,700–2,450` 行**。

---

## 二、`0.2（治理增强）`：4 个原地升级阶段（`M4`–`M7`，不破坏 `0.1` 真身格式）

| 开发阶段 | 主要任务 | 依赖 |
| :--- | :--- | :---: |
| **M4：持久化索引与全文检索** | `SqliteFtsReadModelStore`（`drizzle-orm` + `better-sqlite3` + FTS5 + 反向唤醒旧文档），原地替换 `MemoryReadModelStore` | M3 |
| **M5：实时监听、自动 Git 与多文件回滚** | `chokidar` 目录监听与改名追踪、`simple-git` 异步防风暴提交与版本回退 UI、多文件 `.tmp` 事务回滚与 `audit.jsonl`、`jsdiff` 双栏冲突合并器 | M4 |
| **M6：自动规则、5 入口与 `Sigma.js v3` 双层图谱** | 左轨亮出「筛选与规则（`Rule`）」与「设置（多域/标签色板/规则/监听/版本）」；**多知识域创建/切换与跨知识域同名概念共存（含新建/另建表单与概念侧栏知识域选择器，承接 `0.1.12` 挂账）**；图谱画布原地换 `Sigma.js v3 + d3-force` + BFS 影响分析；`partial / retired` 细分态；**同域别名冲突拦截与概念合并流（`retired + replaced_by` 自动汇总别名与证据）** | M5 |
| **M7：大规模性能与工程哨兵收口** | 1,000 篇性能压测（漂移 `≤ 2s`、重建 `≤ 30s`）；按需启用 `knip / doppel-ts / jscpd / dependency-cruiser` | M6 |

---

## 三、`1.0（第一版交付）`：4 个 AI 与开放生态阶段（`M8`–`M11`）

| 开发阶段 | 主要任务 | 依赖 |
| :--- | :--- | :---: |
| **M8：两阶段受控 LLM 发现器与 LLM Wiki 正文编译** | 槽位解耦模型适配器 + 两阶段语义发现（`term_families` 归族）+ 基于 `evidence[]` 按 Matt 规范起草概念页正文综述草稿（人工闸门） | M7 |
| **M9：多人投递与三角色权限隔离** | 激活 `Owner / Contributor / AIConsumer` 认证链与外部投递审核流，坏凭据 `401` 严拒不降级 | M7 |
| **M10：可答性预检、目录校验门与 MCP 只读消费** | `check_answerable` 可答性预检 + 目录对照校验门 + MCP 只读工具（返回 `summary + 要点 + 显式关系 + 内嵌证据`）+ PII 出域审计 | M9 |
| **M11：整包备份恢复与 Apache Ossie 互操作** | 完整本地备份打包与空目录 `sha256` 校验恢复 + **Apache Ossie YAML** 双向导入导出 | M8–M10 |

---

# 10 测试与验收方案（0.1 黄金剧本与自动化验证）

> **上游依据**：[[产品目标定义]]（`00`）至 [[界面与交互设计]]（`07`）
> **术语单源**：全篇严格遵循 [[术语表]]。
> **核心测试哲学**：**真正的闭环证据只有 6 条黄金剧本实测走通 + 浏览器截图实证**；所有测试夹具强制运行在 `os.tmpdir()` 脱敏临时库，严禁触碰真实笔记目录。

---

## 一、总验收基准（0.1 签收硬门槛）

1. **6 条黄金剧本全绿**（对应 `01` 第四章 + `AC-R1-03 / AC-R3-02 / AC-R3-03 / AC-R5-02`）：在隔离临时库与隔离端口连续跑通两遍（API E2E 8/8 + Playwright 浏览器 E2E 4/4），0 失败、0 脏数据残留；
2. **关键保护单测全绿**（先写破坏用例证红，再证绿）：`## 要点` 区块级替换不损自由正文、坏 YAML 行号报错、`BROADER` 成环 `422`、并发手改 `409`、驳回指纹精准匹配、原文标签只读提取与架构单向依赖守卫；
3. **浏览器真机截图验收**：实拍概念库卡片流、概念详情（`pending` 态 vs `certified` 态按钮互斥）、文档库分色阅读卡与划词侧边浮条、统一 `[↗ Obsidian]` 跳转与图谱浮卡直显要点，确认无布局错乱、无假边、无中点/黑话。

---

## 二、0.1 核心测试矩阵（Vitest 单测 + Playwright E2E）

### 2.1 六条黄金剧本端到端验证

| 剧本 | 验证动作 | 必须通过的断言 |
| :--- | :--- | :--- |
| **剧本 1（入池、双链、要点与驳回）** | 临时库放 3 篇纯 MD（含已有词、新 `[[双链]]`、代码块 `[[假示例]]`）→ 调 `scan` → 确认 1 个概念（填 `summary` + ≥1 条要点 + 自由属性 + 标签）→ 忽略 1 个噪音词 → 切图谱点开节点 | ① `concepts/` 未被扫入文档库；② 原文磁盘字节零变动；③ 代码块内双链被忽略且**0 条共现待审关系**；④ 概念页含内嵌 `evidence[]` 与 `## 要点`；⑤ 图谱浮卡不打开正文直显简介与要点；⑥ 噪音词写入 `decisions.yaml` |
| **剧本 2（显式关系与无假边）** | 仅在已确认概念 A/B 间新建 `DEPENDS_ON`；给已确认概念 C 贴同标签不建关系；测 `BROADER` 自指与 `A→B→A` 成环；切图谱查看 | ① 成环与指向 `pending` 均报 `422`；② 图谱只见 `A──依赖──▶B` 及依据；③ A 与 C 同标签、同文共现均**无假连线** |
| **剧本 3（源漂移与基线核对）** | 修改文档 1 正文 → `scan` → 文档库见 `drifted` → 点「已核对，更新基线」→ 再 `scan` | ① 首次扫描精准标 `drifted`；② 更新基线后回 `synced`；③ 再扫描不重复提醒；④ 再次改文重新触发 |
| **剧本 4（删文清退、删概念级联与重建）** | 删除文档 2 → `scan` → 核查关联概念；删除某概念页文件 → `scan` → 核查 `relations.yaml`；点「重建索引」 | ① 文档 2 自动移出 `sources.yaml` 并返清理提示，关联概念保留且出处标 `relative_path（原文件已移除）`；② 悬空关系自动级联移除并返提示、不卡死校验；③ 重建索引后已确认内容与内嵌证据 100% 完好，剧本 1 忽略词**不复活** |
| **剧本 5（坏 YAML 隔离与 409 防覆盖）** | ① 写入含重复键的损坏概念页 → `scan` → 查看「格式异常」；② 打开已确认概念同时在磁盘改写该文件 → 网页点「保存」 | ① 系统不崩且精确报 `文件路径 + 行号 + 键名`；② 网页保存返 `409` 硬拦截，磁盘手改字节零被覆盖 |
| **剧本 6（分色阅读卡、原文标签与划词新建/关联/另建）** | 独立 API E2E（第 8 项）+ 独立 Playwright 浏览器用例（第 4 条）：打开含 YAML `tags`、行内 `#tag`、双链别名与普通词的文档 → 核查侧栏原文标签与 8 色分色轻阅读卡 → 划选普通词走通侧边浮条「关联已有（`append_evidence`）」与「新建概念（复用原文标签）」→ 真实鼠标拖选已高亮概念与 `[[双链]]` 点「另建」 | ① `GET /api/documents/:id` 返回准确 `source_tags[]`（跳代码块与 URL 锚点）且前端可一键复用（`AC-R1-03`）；② 同概念及别名同色，点击展开轻阅读卡含简介/要点/图谱直达（`AC-R5-02`）；③ 侧边浮条不遮挡正文，下拉选概念不闪退，`POST evidence[]` 与 `PATCH append_evidence`（幂等去重）全程**原始 `.md` 逐字节不变**，同形异义「另建」自动聚焦名称框且重名报错去误导（`AC-R3-02 / AC-R3-03`） |

### 2.2 关键底层单测清单（Vitest）

| 单测模块 | 必测用例 | 对应规则 |
| :--- | :--- | :--- |
| **`block-patcher.test.ts`** | ① 修改 `## 要点` 保存后，`## 说明与思考`（含表格、自定义子标题、代码块内假 `## 要点` 字样）**逐字节完全不变**；② 用户删掉 `## 要点` 标题后保存，安全插入新块且不清空原自由正文 | `06` §2.5 第二道保护 |
| **`decisions.test.ts`** | ① 忽略文档 D 中词 W 后，同篇文档其他新词 Y 不受影响；② 同文档同哈希重扫/重建永不复活；③ 同文档改文（哈希变）或新文档 D2 出现词 W 时允许重新提示；④ `"  Kafka "` 与 `"kafka"` 经 `normalizeTerm` 命中同一指纹 | `06` §2.4 / `AC-R4-01` |
| **`register-scan.test.ts`** | ① `POST /api/documents/register` 只登记不复制原文，越界路径或指向 `concepts/ / ontology/` 返 `403`，超 10 MB 返 `413`；② 非 `.md` 与隐藏目录自动跳过 | `07` §1.1 / `EC-05` |
| **`source-tags.test.ts`** | ① 提取 YAML `tags`（列表与逗号标量）与正文 `#tag` 并去重；② 跳过标题、围栏代码块、行内代码、URL 锚点与纯数字 `#123`；③ 损坏 YAML frontmatter 软容错 | `AC-R1-03` |
| **`validator.test.ts`** | ① `pending` 确认或 `certified` 保存缺 `summary` 或 `key_points` 为空返 `422`；② 同域重名（清晰区分后缀提示）、重复属性键、非法 `spec_version`、劫持保留键返 `422`；③ `BROADER` 成环返 `422` | `VAL-01~05` / `AC-R3-03` |
| **`version-boot.test.ts`** | ① 4 类知识写操作使 `ontology_version + 1`，扫描/基线/忽略/重建不递增；② 模拟断电版本号领先时重载自动 `max(...)` 自愈；③ 缺 `CHEESES_LIBRARY_DIR` 与非回环 `HOST` 启动非零退出 | `06` §三 / `AC-R7-02` |
| **`architecture-boundaries.test.ts`** | 静态守卫 4 条单向依赖红线（`core` 不逆引 `domains`、`domains` 禁绕 `Command`、`discovery` 禁引 `Command`、`web` 禁引 `server` 运行时） | `04` 四条红线 |
| **`ui-contract.test.tsx`** | ① `pending / certified` 按钮严格互斥；② `load_error` 不伪装 `0 条` 空库；③ 8 色分色与轻阅读卡本文/跨文档关系分层；④ 原文标签与划词建卡复用；⑤ 统一 `[↗ Obsidian]` 按钮与无重复侧栏路径 | `02.5` / `AC-R1-03 / AC-R5-02 / AC-R7-01` |

---

## 三、0.1 基础质量检查与隔离纪律

1. **基础命令**：`tsc --noEmit`、`pnpm test`、`pnpm test:e2e`、`biome check`（轻量高速，不引入重型自定义阻塞门禁）；
2. **测试隔离钉**：`vitest.setup.ts` 强制将 `CHEESES_LIBRARY_DIR` 指向 `os.tmpdir()` 临时目录，测试结束自动清理，严禁污染本机真实目录；
3. **独立复跑**：验收阶段由独立测试实例跑通两遍，验收期间人手不操作同一测试实例，并如实列出任何未自动化覆盖项。
