import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  AcknowledgeDocumentResponseSchema,
  ApiErrorEnvelopeSchema,
  ConceptDetailResponseSchema,
  ConceptWriteResponseSchema,
  CreateRelationResponseSchema,
  DeleteRelationResponseSchema,
  DocumentDetailResponseSchema,
  DocumentsTreeResponseSchema,
  GraphResponseSchema,
  ListConceptsResponseSchema,
  MAX_SOURCE_FILE_BYTES,
  PendingConceptDetailResponseSchema,
  RebuildIndexResponseSchema,
  RejectConceptResponseSchema,
  ScanLibraryResponseSchema,
  SystemStatusResponseSchema,
  apiPathHelpers,
  normalizeTerm,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import {
  loadDecisionsFile,
  loadRelationsFile,
  loadSourcesFile,
} from "../../src/core/loader-truth.js";

function writeVaultFile(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

async function jsonRequest(
  app: ReturnType<typeof createApp>["app"],
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await app.request(urlPath, init);
  const json: unknown = await res.json();
  return { status: res.status, json };
}

describe("HTTP API contract & 5 Golden Scenarios (zero-port app.request)", () => {
  it("runs Scenarios 1-4 end-to-end across all 15 endpoints with strict Zod schema validation", async () => {
    const vault = createTempVault();

    // Seed 3 clean markdown notes + ignored non-md / hidden files
    const note1Content = [
      "# Kafka 实践笔记",
      "生产环境使用 [[Apache Kafka|Kafka]] 搭配 [[死信队列]] 处理消费异常。",
      "这里记录一个 [[测试噪音词]] 用于测试永久忽略。",
      "",
      "```markdown",
      "代码块里的 [[假示例概念]] 绝不能被识别为双链。",
      "```",
    ].join("\n");
    const note2Content = [
      "# 消费组排查",
      "当消息积压时需要关注 [[死信队列]] 和 [[独立来源概念]]。",
    ].join("\n");
    const note3Content = [
      "# 流式处理观察",
      "行内代码 `[[行内假示例]]` 不会触发，正文引用 [[Apache Kafka]]。",
    ].join("\n");

    writeVaultFile(vault.realDir, "notes/kafka.md", note1Content);
    writeVaultFile(vault.realDir, "notes/sub/consumer.md", note2Content);
    writeVaultFile(vault.realDir, "articles/stream.md", note3Content);
    writeVaultFile(vault.realDir, "notes/readme.txt", "non-markdown file ignored");
    writeVaultFile(vault.realDir, ".obsidian/workspace.md", "hidden [[隐藏概念]] ignored");

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();

    // 1. Initial system status (basename only, never leaks absolute path).
    // M5：boot 自动同步（runSyncedScan("boot")）在 initializeOnBoot 内完成，
    // 3 篇笔记已在启动时入池，counts.docs 反映纳管文档数（不再为 0）。
    const status0 = await jsonRequest(app, "GET", API_PATHS.SYSTEM_STATUS);
    expect(status0.status).toBe(200);
    const parsedStatus0 = SystemStatusResponseSchema.parse(status0.json);
    expect(parsedStatus0.library_name).toBe(path.basename(vault.realDir));
    expect(parsedStatus0.library_name).not.toContain(path.sep);
    expect(parsedStatus0.load_error).toBeNull();
    expect(parsedStatus0.counts.docs).toBe(3);
    expect(parsedStatus0.last_synced_at).not.toBeNull();

    // 2. Scenario 1: Manual calibrate scan (顶栏「立即校准」语义)
    const scan1 = await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    expect(scan1.status).toBe(200);
    const parsedScan1 = ScanLibraryResponseSchema.parse(scan1.json);
    expect(parsedScan1.scanned_docs).toBe(3);
    expect(parsedScan1.drifted_count).toBe(0);
    expect(parsedScan1.auto_removed_docs).toEqual([]);
    expect(parsedScan1.auto_cleaned_relations).toEqual([]);
    expect(parsedScan1.invalid_concepts).toEqual([]);
    // Pending: Apache Kafka, 死信队列, 测试噪音词, 独立来源概念 (NOT 假示例概念 / 行内假示例 / 隐藏概念)
    expect(parsedScan1.pending_count).toBe(4);

    // Verify original notes are untouched byte-for-byte
    expect(fs.readFileSync(path.join(vault.realDir, "notes/kafka.md"), "utf8")).toBe(note1Content);

    // List pending concepts
    const pendingListRes = await jsonRequest(app, "GET", `${API_PATHS.CONCEPTS}?status=pending`);
    expect(pendingListRes.status).toBe(200);
    const pendingList = ListConceptsResponseSchema.parse(pendingListRes.json);
    expect(pendingList.items.map((i) => i.name).sort()).toEqual(
      ["Apache Kafka", "测试噪音词", "死信队列", "独立来源概念"].sort(),
    );

    // Check pending detail with URL-encoded Chinese pending_key (route order before /:id)
    const dlqKey = normalizeTerm("死信队列");
    const pendingDetailRes = await jsonRequest(
      app,
      "GET",
      apiPathHelpers.conceptPendingByKey(dlqKey),
    );
    expect(pendingDetailRes.status).toBe(200);
    const pendingDetail = PendingConceptDetailResponseSchema.parse(pendingDetailRes.json);
    expect(pendingDetail.evidence).toHaveLength(2);
    expect(pendingDetail.evidence.every((e) => e.source_exists)).toBe(true);

    // Confirm pending concept: Apache Kafka
    const confirmKafkaRes = await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
      pending_key: normalizeTerm("Apache Kafka"),
      name: "Apache Kafka",
      aliases: ["Kafka"],
      summary: "高吞吐分布式事件流与消息队列系统。",
      key_points: ["顺序写盘与零拷贝带来高吞吐", "消费者组按分区并行消费"],
      tags: ["消息队列"],
      properties: { 通信协议: "TCP", 保留期: "7天" },
    });
    expect(confirmKafkaRes.status).toBe(200);
    const confirmedKafka = ConceptWriteResponseSchema.parse(confirmKafkaRes.json);
    expect(confirmedKafka.concept.evidence).toHaveLength(2);
    expect(confirmedKafka.concept.note_path).toBe("concepts/Apache-Kafka.md");
    expect(confirmedKafka.ontology_version).toBe(2);

    // Verify embedded evidence & ## 要点 written to disk concept page
    const kafkaDiskContent = fs.readFileSync(
      path.join(vault.realDir, confirmedKafka.concept.note_path),
      "utf8",
    );
    expect(kafkaDiskContent).toContain("evidence:");
    expect(kafkaDiskContent).toContain("notes/kafka.md");
    expect(kafkaDiskContent).toContain("## 要点");

    // Confirm pending concept: 死信队列 & 独立来源概念 (from note2 only)
    const confirmDlqRes = await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
      pending_key: dlqKey,
      name: "死信队列",
      aliases: ["DLQ"],
      summary: "用于隔离持续消费失败消息的专用队列。",
      key_points: ["防止毒丸消息阻塞主分区消费"],
      tags: ["消息队列"],
      properties: {},
    });
    const confirmedDlq = ConceptWriteResponseSchema.parse(confirmDlqRes.json);

    const confirmSingleRes = await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
      pending_key: normalizeTerm("独立来源概念"),
      name: "独立来源概念",
      summary: "仅在 note2 中出现的概念，用于验证删文后的来源缺失提示。",
      key_points: ["删文后保留为独立概念"],
      tags: ["观察"],
      properties: {},
    });
    const confirmedSingle = ConceptWriteResponseSchema.parse(confirmSingleRes.json);

    // Reject noise word 测试噪音词
    const rejectRes = await jsonRequest(app, "POST", API_PATHS.CONCEPTS_REJECT, {
      pending_key: normalizeTerm("测试噪音词"),
    });
    expect(rejectRes.status).toBe(200);
    expect(RejectConceptResponseSchema.parse(rejectRes.json)).toEqual({ rejected: true });
    expect(loadDecisionsFile(vault.realDir).file.decisions).toHaveLength(1);

    // Rescan right away: concepts/ MUST NOT be scanned as SourceDocuments, rejected word stays gone
    const scanAfterConfirm = await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    const parsedScanAfterConfirm = ScanLibraryResponseSchema.parse(scanAfterConfirm.json);
    expect(parsedScanAfterConfirm.scanned_docs).toBe(3);
    expect(parsedScanAfterConfirm.pending_count).toBe(0);

    // 3. Scenario 2: Explicit relations, BROADER cycle 422, no fake edges
    // Create manual concept C with SAME tag "消息队列" as Kafka & DLQ
    const createCRes = await jsonRequest(app, "POST", API_PATHS.CONCEPTS, {
      name: "RabbitMQ",
      aliases: ["RMQ"],
      summary: "基于 AMQP 协议的轻量级消息代理。",
      key_points: ["适合复杂路由与低延迟任务队列"],
      tags: ["消息队列"],
      properties: { 协议: "AMQP" },
    });
    expect(createCRes.status).toBe(200);
    const conceptC = ConceptWriteResponseSchema.parse(createCRes.json);
    expect(conceptC.concept.evidence).toEqual([]);

    // Explicit DEPENDS_ON between Kafka and DLQ
    const rel1Res = await jsonRequest(app, "POST", API_PATHS.RELATIONS, {
      source_id: confirmedKafka.concept.id,
      target_id: confirmedDlq.concept.id,
      relation_type: "DEPENDS_ON",
      rationale: "消费失败消息转入死信队列隔离，避免阻塞主分区",
    });
    expect(rel1Res.status).toBe(200);
    const rel1 = CreateRelationResponseSchema.parse(rel1Res.json);

    // BROADER self-loop -> 422
    const selfLoopRes = await jsonRequest(app, "POST", API_PATHS.RELATIONS, {
      source_id: confirmedKafka.concept.id,
      target_id: confirmedKafka.concept.id,
      relation_type: "BROADER",
      rationale: "非法自指",
    });
    expect(selfLoopRes.status).toBe(422);
    ApiErrorEnvelopeSchema.parse(selfLoopRes.json);

    // BROADER A -> C, then C -> A -> 422 cycle interception
    const broader1Res = await jsonRequest(app, "POST", API_PATHS.RELATIONS, {
      source_id: confirmedKafka.concept.id,
      target_id: conceptC.concept.id,
      relation_type: "BROADER",
      rationale: "演示上位关系",
    });
    expect(broader1Res.status).toBe(200);
    const broader1 = CreateRelationResponseSchema.parse(broader1Res.json);

    const cycleRes = await jsonRequest(app, "POST", API_PATHS.RELATIONS, {
      source_id: conceptC.concept.id,
      target_id: confirmedKafka.concept.id,
      relation_type: "BROADER",
      rationale: "成环尝试",
    });
    expect(cycleRes.status).toBe(422);
    ApiErrorEnvelopeSchema.parse(cycleRes.json);

    // Delete broader1 via DELETE /api/relations/:id
    const delRelRes = await jsonRequest(
      app,
      "DELETE",
      apiPathHelpers.relationById(broader1.relation.id),
    );
    expect(delRelRes.status).toBe(200);
    DeleteRelationResponseSchema.parse(delRelRes.json);

    // Relation pointing to nonexistent/pending concept -> 422
    const invalidEndpointRes = await jsonRequest(app, "POST", API_PATHS.RELATIONS, {
      source_id: confirmedKafka.concept.id,
      target_id: "pending-does-not-exist",
      relation_type: "RELATED_TO",
      rationale: "指向未确认概念",
    });
    expect(invalidEndpointRes.status).toBe(422);
    ApiErrorEnvelopeSchema.parse(invalidEndpointRes.json);

    // Graph query around Kafka: ONLY Kafka & DLQ (NO fake edge to RabbitMQ despite shared tag!)
    const graphCenterRes = await jsonRequest(
      app,
      "GET",
      `${API_PATHS.GRAPH}?center_id=${encodeURIComponent(confirmedKafka.concept.id)}&relation_type=`,
    );
    expect(graphCenterRes.status).toBe(200);
    const graphCenter = GraphResponseSchema.parse(graphCenterRes.json);
    expect(graphCenter.nodes.map((n) => n.id)).toEqual([
      confirmedKafka.concept.id,
      confirmedDlq.concept.id,
    ]);
    expect(graphCenter.edges).toHaveLength(1);
    expect(graphCenter.edges[0]?.relation_type).toBe("DEPENDS_ON");
    expect(graphCenter.nodes[0]?.key_points).toHaveLength(2);

    // 4. Scenario 3: Source drift & acknowledge baseline
    writeVaultFile(
      vault.realDir,
      "notes/kafka.md",
      `${note1Content}\n新增一行用于触发文档漂移。\n`,
    );
    const scanDriftRes = await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    const scanDrift = ScanLibraryResponseSchema.parse(scanDriftRes.json);
    expect(scanDrift.drifted_count).toBe(1);

    const driftedDocsRes = await jsonRequest(
      app,
      "GET",
      `${API_PATHS.DOCUMENTS_TREE}?drifted_only=true`,
    );
    expect(driftedDocsRes.status).toBe(200);
    const driftedDocs = DocumentsTreeResponseSchema.parse(driftedDocsRes.json);
    expect(driftedDocs.items).toHaveLength(1);
    expect(driftedDocs.drifted_count).toBe(1);
    expect(driftedDocs.total).toBe(3);
    expect(driftedDocs.tree.length).toBeGreaterThan(0);

    const kafkaDocId = driftedDocs.items[0]!.id;
    const docDetailRes = await jsonRequest(app, "GET", apiPathHelpers.documentById(kafkaDocId));
    expect(docDetailRes.status).toBe(200);
    const docDetail = DocumentDetailResponseSchema.parse(docDetailRes.json);
    expect(docDetail.document.status).toBe("drifted");
    expect(docDetail.wikilinks.length).toBeGreaterThanOrEqual(2);
    expect(
      docDetail.mentioned_concepts.some(
        (m) => m.kind === "certified" && m.id === confirmedKafka.concept.id,
      ),
    ).toBe(true);

    // Acknowledge baseline -> drifted -> synced
    const ackRes = await jsonRequest(app, "POST", apiPathHelpers.documentAcknowledge(kafkaDocId));
    expect(ackRes.status).toBe(200);
    const acked = AcknowledgeDocumentResponseSchema.parse(ackRes.json);
    expect(acked.document.status).toBe("synced");

    // Rescan -> still synced (0 drifted)
    const scanAfterAck = ScanLibraryResponseSchema.parse(
      (await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN)).json,
    );
    expect(scanAfterAck.drifted_count).toBe(0);

    // 5. Scenario 4: Delete doc2 -> auto evict sources.yaml & all_sources_removed;
    // Delete DLQ concept page -> auto cascade-clean relation;
    // Rebuild index -> rejected term does NOT resurrect!
    // Restore note1 to original content so rejected hash still matches its decision entry
    writeVaultFile(vault.realDir, "notes/kafka.md", note1Content);
    fs.rmSync(path.join(vault.realDir, "notes/sub/consumer.md"));

    const scanAfterDocDelRes = await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    const scanAfterDocDel = ScanLibraryResponseSchema.parse(scanAfterDocDelRes.json);
    expect(scanAfterDocDel.auto_removed_docs).toEqual(["notes/sub/consumer.md"]);
    expect(
      loadSourcesFile(vault.realDir).file.documents.some(
        (d) => d.relative_path === "notes/sub/consumer.md",
      ),
    ).toBe(false);

    // Concept whose ONLY source was note2 now reports all_sources_removed: true
    const singleDetailRes = await jsonRequest(
      app,
      "GET",
      apiPathHelpers.conceptById(confirmedSingle.concept.id),
    );
    expect(singleDetailRes.status).toBe(200);
    const singleDetail = ConceptDetailResponseSchema.parse(singleDetailRes.json);
    expect(singleDetail.all_sources_removed).toBe(true);
    expect(singleDetail.evidence[0]?.source_exists).toBe(false);
    expect(singleDetail.evidence[0]?.relative_path).toBe("notes/sub/consumer.md");

    // Manual concept (evidence: []) MUST have all_sources_removed: false
    const manualDetail = ConceptDetailResponseSchema.parse(
      (await jsonRequest(app, "GET", apiPathHelpers.conceptById(conceptC.concept.id))).json,
    );
    expect(manualDetail.all_sources_removed).toBe(false);

    // Delete DLQ concept page on disk -> scan auto-cleans dangling relation rel1
    fs.rmSync(path.join(vault.realDir, confirmedDlq.concept.note_path));
    const scanAfterConceptDel = ScanLibraryResponseSchema.parse(
      (await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN)).json,
    );
    expect(scanAfterConceptDel.auto_cleaned_relations).toHaveLength(1);
    expect(scanAfterConceptDel.auto_cleaned_relations[0]?.id).toBe(rel1.relation.id);
    expect(loadRelationsFile(vault.realDir).file.relations).toHaveLength(0);

    // Rebuild index -> certified concepts & embedded evidence intact, rejected word does NOT resurrect
    const rebuildRes = await jsonRequest(app, "POST", API_PATHS.LIBRARY_REBUILD_INDEX);
    expect(rebuildRes.status).toBe(200);
    const rebuilt = RebuildIndexResponseSchema.parse(rebuildRes.json);
    expect(rebuilt.concepts_count).toBe(3); // Kafka, 独立来源概念, RabbitMQ
    expect(rebuilt.relations_count).toBe(0);
    expect(rebuilt.documents_count).toBe(2);

    const statusAfterRebuild = SystemStatusResponseSchema.parse(
      (await jsonRequest(app, "GET", API_PATHS.SYSTEM_STATUS)).json,
    );
    expect(statusAfterRebuild.counts.concepts).toBe(3);
    // Note: 死信队列 was deleted as a concept page so [[死信队列]] in kafka.md is discovered as pending again,
    // while 测试噪音词 MUST NOT resurrect because its decision fingerprint matches note1Content!
    const pendingAfterRebuild = ListConceptsResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.CONCEPTS}?status=pending`)).json,
    );
    expect(pendingAfterRebuild.items.some((i) => i.name === "测试噪音词")).toBe(false);
    expect(pendingAfterRebuild.items.some((i) => i.name === "死信队列")).toBe(true);
  });

  it("runs Scenario 5: invalid YAML isolation, 409 conflict protection, and block-patcher free-body preservation", async () => {
    const vault = createTempVault();
    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();

    // Create a valid concept first
    const createdRes = await jsonRequest(app, "POST", API_PATHS.CONCEPTS, {
      name: "分片路由",
      summary: "按分区键将数据分散至多个存储节点。",
      key_points: ["避免单点写入瓶颈"],
      tags: ["分布式"],
      properties: { 类型: "哈希分片" },
    });
    const created = ConceptWriteResponseSchema.parse(createdRes.json);
    const conceptAbs = path.join(vault.realDir, created.concept.note_path);

    // Simulate Obsidian adding rich free body (including a fake ## 要点 inside a fenced code block)
    const freeBodyAddition = [
      "",
      "## 说明与思考",
      "这里是用户在 Obsidian 撰写的自由思考。",
      "",
      "```markdown",
      "## 要点",
      "- 代码块里的假要点绝不能被覆盖",
      "```",
      "",
      "| 方案 | 特点 |",
      "| :--- | :--- |",
      "| 一致性哈希 | 扩缩容迁移少 |",
      "",
    ].join("\n");

    const diskBeforeConflict = fs.readFileSync(conceptAbs, "utf8") + freeBodyAddition;
    fs.writeFileSync(conceptAbs, diskBeforeConflict, "utf8");

    // 1. PATCH with stale expected_file_sha256 -> 409 CONFLICT_DISK_MODIFIED (with ours/theirs), disk untouched
    const conflictRes = await jsonRequest(
      app,
      "PATCH",
      apiPathHelpers.conceptById(created.concept.id),
      {
        name: "分片路由",
        summary: "尝试覆盖",
        key_points: ["新要点"],
        expected_file_sha256: created.file_sha256,
      },
    );
    expect(conflictRes.status).toBe(409);
    const conflictEnv = ApiErrorEnvelopeSchema.parse(conflictRes.json);
    expect(conflictEnv.error.code).toBe("CONFLICT_DISK_MODIFIED");
    expect(conflictEnv.error.conflict?.ours).toContain("- 新要点");
    expect(conflictEnv.error.conflict?.theirs).toBe(diskBeforeConflict);
    expect(conflictEnv.error.conflict?.latest_file_sha256).toBeTypeOf("string");
    expect(fs.readFileSync(conceptAbs, "utf8")).toBe(diskBeforeConflict);

    // 2. PATCH attempting to send forbidden `free_body_markdown` -> 422 VALIDATION_ERROR
    const forbiddenFieldRes = await jsonRequest(
      app,
      "PATCH",
      apiPathHelpers.conceptById(created.concept.id),
      {
        name: "分片路由",
        summary: "有效简介",
        key_points: ["要点 1"],
        expected_file_sha256: created.file_sha256,
        free_body_markdown: "试图篡改自由正文",
      },
    );
    expect(forbiddenFieldRes.status).toBe(422);
    ApiErrorEnvelopeSchema.parse(forbiddenFieldRes.json);

    // 3. Reload latest sha256 -> PATCH succeeds and preserves free body byte-for-byte
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_REBUILD_INDEX);
    const detail = ConceptDetailResponseSchema.parse(
      (await jsonRequest(app, "GET", apiPathHelpers.conceptById(created.concept.id))).json,
    );

    const savedRes = await jsonRequest(
      app,
      "PATCH",
      apiPathHelpers.conceptById(created.concept.id),
      {
        name: "分片路由",
        summary: "更新后的简介",
        key_points: ["要点 A", "要点 B"],
        expected_file_sha256: detail.file_sha256,
      },
    );
    expect(savedRes.status).toBe(200);
    const saved = ConceptWriteResponseSchema.parse(savedRes.json);
    expect(saved.concept.key_points).toEqual(["要点 A", "要点 B"]);

    const diskAfterSave = fs.readFileSync(conceptAbs, "utf8");
    expect(diskAfterSave).toContain("## 说明与思考");
    expect(diskAfterSave).toContain("- 代码块里的假要点绝不能被覆盖");
    expect(diskAfterSave).toContain("| 一致性哈希 | 扩缩容迁移少 |");

    // 4. Write malformed concept page with duplicate YAML keys -> scan isolates as invalid with exact line & field
    const brokenYaml = [
      "---",
      'spec_version: "1.0"',
      'id: "c-broken-0001"',
      "domain_ids:",
      '  - "d0000001-0000-4000-8000-000000000001"',
      'name: "损坏概念"',
      'summary: "第一次定义"',
      'summary: "重复键触发异常"',
      'certification: "certified"',
      "ontology_version: 1",
      "---",
      "",
      "# 损坏概念",
    ].join("\n");
    writeVaultFile(vault.realDir, "concepts/broken-concept.md", brokenYaml);

    const scanBroken = ScanLibraryResponseSchema.parse(
      (await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN)).json,
    );
    expect(scanBroken.invalid_concepts).toHaveLength(1);
    expect(scanBroken.invalid_concepts[0]?.note_path).toBe("concepts/broken-concept.md");
    expect(scanBroken.invalid_concepts[0]?.error.file).toBe("concepts/broken-concept.md");
    expect(scanBroken.invalid_concepts[0]?.error.line).toBe(8);
    expect(scanBroken.invalid_concepts[0]?.error.field).toBe("summary");

    const invalidList = ListConceptsResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.CONCEPTS}?status=invalid`)).json,
    );
    expect(invalidList.items).toHaveLength(1);
    expect(invalidList.counts.invalid).toBe(1);

    const status = SystemStatusResponseSchema.parse(
      (await jsonRequest(app, "GET", API_PATHS.SYSTEM_STATUS)).json,
    );
    expect(status.counts.invalid_concepts).toBe(1);
  });

  it("serves GET /api/documents/tree as the register replacement (ADR-039): boot auto-sync ingestion, EC-05 skip semantics, zero-copy, and sandbox-safe projections", async () => {
    const vault = createTempVault();
    const noteContent = "# 单篇导入\n文中提及 [[单篇新词]]。\n";
    writeVaultFile(vault.realDir, "notes/single.md", noteContent);
    writeVaultFile(vault.realDir, "notes/plain.txt", "plain text");
    writeVaultFile(vault.realDir, "concepts/existing.md", "# existing concept");
    writeVaultFile(vault.realDir, "ontology/sources.yaml", 'spec_version: "1.0"\ndocuments: []\n');
    writeVaultFile(vault.realDir, ".hidden/secret.md", "# secret");

    // Create > 10 MB markdown file
    const oversizedPath = path.join(vault.realDir, "notes/huge.md");
    fs.writeFileSync(oversizedPath, Buffer.alloc(MAX_SOURCE_FILE_BYTES + 1024, "a"));

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();

    // Boot auto-sync (replaces the removed manual register): ONLY the eligible note is ingested
    const tree1 = DocumentsTreeResponseSchema.parse(
      (await jsonRequest(app, "GET", API_PATHS.DOCUMENTS_TREE)).json,
    );
    expect(tree1.items.map((item) => item.relative_path)).toEqual(["notes/single.md"]);
    expect(tree1.total).toBe(1);
    expect(tree1.drifted_count).toBe(0);
    expect(tree1.items[0]?.status).toBe("synced");
    expect(tree1.items[0]?.pending_count).toBe(1);
    expect(fs.readFileSync(path.join(vault.realDir, "notes/single.md"), "utf8")).toBe(noteContent);

    // EC-05：树与汇总表绝不出现产物目录 / 隐藏目录 / 超 10MB / 非 .md 路径（沙箱过滤面迁移）
    const treeJson = JSON.stringify(tree1);
    expect(treeJson).not.toContain("concepts/existing.md");
    expect(treeJson).not.toContain("ontology/sources.yaml");
    expect(treeJson).not.toContain(".hidden");
    expect(treeJson).not.toContain("notes/huge.md");
    expect(treeJson).not.toContain("notes/plain.txt");
    for (const item of tree1.items) {
      expect(item.relative_path.startsWith("/")).toBe(false);
    }

    // AC-R1-02 / 契约 06 §1：.cheeses/ 内仅允许派生索引与本机私有安全配置（零 .md 副本、零与原文同字节文件）
    const cheesesDir = path.join(vault.realDir, ".cheeses");
    expect(fs.existsSync(cheesesDir)).toBe(true);
    const cheesesEntries = fs.readdirSync(cheesesDir);
    const allowedIndexFiles = new Set([
      "index.sqlite",
      "index.sqlite-wal",
      "index.sqlite-shm",
      "collab.sqlite",
      "collab.sqlite-wal",
      "collab.sqlite-shm",
      "vectors.sqlite",
      "vectors.sqlite-wal",
      "vectors.sqlite-shm",
      "audit-chain-head.json",
      "write-intent.json",
      "local-security.json",
    ]);
    for (const name of cheesesEntries) {
      expect(allowedIndexFiles.has(name), `.cheeses/ 内出现非法文件：${name}`).toBe(true);
    }
    expect(cheesesEntries.filter((name) => name.toLowerCase().endsWith(".md"))).toEqual([]);
    const originalBytes = fs.readFileSync(path.join(vault.realDir, "notes/single.md"));
    for (const name of cheesesEntries) {
      const derivedBytes = fs.readFileSync(path.join(cheesesDir, name));
      expect(derivedBytes.equals(originalBytes), `派生文件 ${name} 与原文同字节`).toBe(false);
    }

    // Drift flow on the tree surface: modify file -> drifted_only filter -> acknowledge -> synced
    writeVaultFile(
      vault.realDir,
      "notes/single.md",
      `${noteContent}\n新增一行用于触发文档漂移。\n`,
    );
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    const driftedTree = DocumentsTreeResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.DOCUMENTS_TREE}?drifted_only=true`)).json,
    );
    expect(driftedTree.items).toHaveLength(1);
    const driftedId = driftedTree.items[0]!.id;
    expect(driftedTree.items[0]?.status).toBe("drifted");

    const ackRes = await jsonRequest(app, "POST", apiPathHelpers.documentAcknowledge(driftedId));
    expect(ackRes.status).toBe(200);
    const acked = AcknowledgeDocumentResponseSchema.parse(ackRes.json);
    expect(acked.document.status).toBe("synced");

    const syncedTree = DocumentsTreeResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.DOCUMENTS_TREE}?drifted_only=true`)).json,
    );
    expect(syncedTree.items).toHaveLength(0);
    expect(syncedTree.drifted_count).toBe(0);

    // GET /api/documents/:id -> 404 NOT_FOUND envelope for unknown id
    const missingDocRes = await jsonRequest(
      app,
      "GET",
      apiPathHelpers.documentById("00000000-0000-4000-8000-000000000000"),
    );
    expect(missingDocRes.status).toBe(404);
    expect(ApiErrorEnvelopeSchema.parse(missingDocRes.json).error.code).toBe("NOT_FOUND");

    // Unknown route -> 404 ApiErrorEnvelope
    const notFoundRes = await jsonRequest(app, "GET", "/api/does-not-exist");
    expect(notFoundRes.status).toBe(404);
    ApiErrorEnvelopeSchema.parse(notFoundRes.json);

    // Malformed JSON -> 422 ApiErrorEnvelope (write surface migrated to settings)
    const badJsonRes = await app.request(API_PATHS.SETTINGS_IGNORE_PATHS, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad-json",
    });
    expect(badJsonRes.status).toBe(422);
    ApiErrorEnvelopeSchema.parse(await badJsonRes.json());
  });
});
