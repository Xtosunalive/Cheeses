import assert from "node:assert/strict";
import {
  API_PATHS,
  ConceptDetailResponseSchema,
  ConceptWriteResponseSchema,
  CreateRelationResponseSchema,
  DeleteRelationResponseSchema,
  GraphResponseSchema,
  apiPathHelpers,
} from "../../../packages/shared/src/index.js";
import type { CaseRunner, GoldenContext } from "../api-e2e-context.js";
import { INITIAL_KAFKA_CONCEPT_ID } from "../fixtures.js";

export async function runGoldenScenario2(runCase: CaseRunner, ctx: GoldenContext): Promise<void> {
  const { api, state } = ctx;

  await runCase(
    "剧本 2: 新建同标签概念 C 无假边、显式建关系、BROADER 自指/成环/未确认端点/缺依据 422 硬拦截",
    async () => {
      // Validation checks on manual concept creation（要点选填：空要点的 422 断言随 ADR-096 撤除）
      await api.expectError("POST", API_PATHS.CONCEPTS, 422, {
        name: "   ",
        summary: "空白概念名应报 422",
        key_points: ["要点"],
      });

      // Create certified concept C sharing tag "消息队列" with Kafka & 死信队列, WITHOUT any relation
      const createdC = await api.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS,
        ConceptWriteResponseSchema,
        {
          name: "消息总线",
          summary: "统一事件发布订阅抽象层，用于验证同标签绝不生成假连线。",
          key_points: ["屏蔽底层不同消息中间件的客户端差异"],
          tags: ["消息队列"],
        },
      );
      state.conceptCId = createdC.concept.id;
      assert.deepEqual(createdC.concept.evidence, []);

      // Create certified concept D for BROADER hierarchy & cycle tests
      //（要点选填 `ADR-096`：D 不填要点，实证手工新建概念 0 要点即可落盘）
      const createdD = await api.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS,
        ConceptWriteResponseSchema,
        {
          name: "分布式基础设施",
          summary: "支撑分布式系统通信与容错的底层组件集合。",
          key_points: [],
          tags: ["基础设施"],
        },
      );
      state.conceptDId = createdD.concept.id;
      state.conceptDNotePath = createdD.concept.note_path;
      assert.deepEqual(
        createdD.concept.key_points,
        [],
        "手工新建概念不填要点时 key_points 应为空数组",
      );

      // Red-team 422 checks for POST /api/relations
      // 1. Missing rationale
      await api.expectError("POST", API_PATHS.RELATIONS, 422, {
        source_id: INITIAL_KAFKA_CONCEPT_ID,
        target_id: state.dlqConceptId,
        relation_type: "DEPENDS_ON",
        rationale: "   ",
      });
      // 2. Self-loop BROADER
      await api.expectError("POST", API_PATHS.RELATIONS, 422, {
        source_id: INITIAL_KAFKA_CONCEPT_ID,
        target_id: INITIAL_KAFKA_CONCEPT_ID,
        relation_type: "BROADER",
        rationale: "自指测试",
      });
      // 3. Self-loop DEPENDS_ON
      await api.expectError("POST", API_PATHS.RELATIONS, 422, {
        source_id: INITIAL_KAFKA_CONCEPT_ID,
        target_id: INITIAL_KAFKA_CONCEPT_ID,
        relation_type: "DEPENDS_ON",
        rationale: "非 BROADER 自指同样应被 422 拦截",
      });
      // 4. Target is pending or non-existent concept
      await api.expectError("POST", API_PATHS.RELATIONS, 422, {
        source_id: INITIAL_KAFKA_CONCEPT_ID,
        target_id: "pending:缓存穿透",
        relation_type: "RELATED_TO",
        rationale: "尝试连接未确认概念",
      });
      await api.expectError("POST", API_PATHS.RELATIONS, 422, {
        source_id: INITIAL_KAFKA_CONCEPT_ID,
        target_id: "00000000-0000-4000-8000-999999999999",
        relation_type: "DEPENDS_ON",
        rationale: "尝试连接不存在概念",
      });

      // Create valid DEPENDS_ON: Apache Kafka -> 死信队列
      const rel1 = await api.expectSuccess(
        "POST",
        API_PATHS.RELATIONS,
        CreateRelationResponseSchema,
        {
          source_id: INITIAL_KAFKA_CONCEPT_ID,
          target_id: state.dlqConceptId,
          relation_type: "DEPENDS_ON",
          rationale: "消费失败消息转入死信队列，避免阻塞主分区消费",
        },
      );
      state.relationKafkaToDlqId = rel1.relation.id;
      assert.equal(rel1.relation.assertion_origin, "explicit_human");
      assert.equal(rel1.relation.certification, "certified");

      // Create valid BROADER: Apache Kafka -> 分布式基础设施
      const rel2 = await api.expectSuccess(
        "POST",
        API_PATHS.RELATIONS,
        CreateRelationResponseSchema,
        {
          source_id: INITIAL_KAFKA_CONCEPT_ID,
          target_id: state.conceptDId,
          relation_type: "BROADER",
          rationale: "Kafka 属于分布式基础设施体系",
        },
      );
      state.relationKafkaToDId = rel2.relation.id;

      // Direct 2-node BROADER cycle: D -> A (with A -> D already present) MUST return 422 (EC-07 / VAL-02)
      await api.expectError("POST", API_PATHS.RELATIONS, 422, {
        source_id: state.conceptDId,
        target_id: INITIAL_KAFKA_CONCEPT_ID,
        relation_type: "BROADER",
        rationale: "测试 2 节点直接成环拦截",
      });

      // Transitive 3-node BROADER cycle: B -> A -> D -> B
      const relBtoA = await api.expectSuccess(
        "POST",
        API_PATHS.RELATIONS,
        CreateRelationResponseSchema,
        {
          source_id: state.dlqConceptId,
          target_id: INITIAL_KAFKA_CONCEPT_ID,
          relation_type: "BROADER",
          rationale: "临时测试传递环路",
        },
      );
      await api.expectError("POST", API_PATHS.RELATIONS, 422, {
        source_id: state.conceptDId,
        target_id: state.dlqConceptId,
        relation_type: "BROADER",
        rationale: "测试 3 节点传递成环拦截",
      });

      // Delete temporary B -> A relation
      const deletedRel = await api.expectSuccess(
        "DELETE",
        apiPathHelpers.relationById(relBtoA.relation.id),
        DeleteRelationResponseSchema,
      );
      assert.equal(deletedRel.deleted, true);

      // Verify GET /api/graph has ONLY explicit edges and ZERO fake edges for same-tag concept C
      const fullGraph = await api.expectSuccess("GET", API_PATHS.GRAPH, GraphResponseSchema);
      assert.equal(fullGraph.edges.length, 2, "图谱中应仅存在 2 条显式关系");
      const edgeIds = fullGraph.edges.map((e) => e.id).sort();
      assert.deepEqual(edgeIds, [state.relationKafkaToDlqId, state.relationKafkaToDId].sort());

      const fakeEdgesTouchingC = fullGraph.edges.filter(
        (e) => e.source_id === state.conceptCId || e.target_id === state.conceptCId,
      );
      assert.equal(fakeEdgesTouchingC.length, 0, "同标签概念 C 绝不能出现任何假连线");

      // Center 1-hop & relation_type filter
      const filteredGraph = await api.expectSuccess(
        "GET",
        `${API_PATHS.GRAPH}?center_id=${encodeURIComponent(INITIAL_KAFKA_CONCEPT_ID)}&relation_type=DEPENDS_ON`,
        GraphResponseSchema,
      );
      assert.equal(filteredGraph.center_id, INITIAL_KAFKA_CONCEPT_ID);
      assert.equal(filteredGraph.edges.length, 1);
      assert.equal(filteredGraph.edges[0]?.id, state.relationKafkaToDlqId);
      assert.ok(
        !filteredGraph.nodes.some((n) => n.id === state.conceptCId),
        "1 跳中心过滤下同标签无连线的概念 C 不应作为邻居连入",
      );

      // AC-R2-02: Rename concept preserves immutable UUID, explicit relations, and embedded evidence
      const dlqBeforeRename = await api.expectSuccess(
        "GET",
        apiPathHelpers.conceptById(state.dlqConceptId),
        ConceptDetailResponseSchema,
      );
      const renamedDlq = await api.expectSuccess(
        "PATCH",
        apiPathHelpers.conceptById(state.dlqConceptId),
        ConceptWriteResponseSchema,
        {
          name: "死信队列 DLQ",
          aliases: dlqBeforeRename.concept.aliases,
          summary: dlqBeforeRename.concept.summary,
          key_points: dlqBeforeRename.concept.key_points,
          tags: dlqBeforeRename.concept.tags,
          properties: dlqBeforeRename.concept.properties,
          expected_file_sha256: dlqBeforeRename.file_sha256,
        },
      );
      assert.equal(renamedDlq.concept.id, state.dlqConceptId, "改名后概念 UUID 必须保持不变");
      const detailAfterRename = await api.expectSuccess(
        "GET",
        apiPathHelpers.conceptById(state.dlqConceptId),
        ConceptDetailResponseSchema,
      );
      assert.equal(detailAfterRename.concept.name, "死信队列 DLQ");
      assert.ok(
        detailAfterRename.relations.some((r) => r.id === state.relationKafkaToDlqId),
        "概念改名后既有显式关系不得断链 (AC-R2-02)",
      );
      assert.ok(detailAfterRename.evidence.length >= 1, "概念改名后内嵌来源证据必须完好");
      // Restore original name for downstream readability
      await api.expectSuccess(
        "PATCH",
        apiPathHelpers.conceptById(state.dlqConceptId),
        ConceptWriteResponseSchema,
        {
          name: "死信队列",
          aliases: detailAfterRename.concept.aliases,
          summary: detailAfterRename.concept.summary,
          key_points: detailAfterRename.concept.key_points,
          tags: detailAfterRename.concept.tags,
          properties: detailAfterRename.concept.properties,
          expected_file_sha256: detailAfterRename.file_sha256,
        },
      );
    },
  );
}
