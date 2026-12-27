import { Button, Empty, Input, Segmented, Tooltip, Typography, theme } from "antd";
import { Maximize2, Search, ZoomIn, ZoomOut } from "lucide-react";
import { useMemo, useState } from "react";
import { GraphSvgCanvas } from "./V313GraphCanvas";
import { type V313GraphNode, V313_GRAPH_EDGES, V313_GRAPH_NODES } from "./v313-demo-data";

type GraphScopeMode = "all" | "direct";

function GraphToolbar({
  search,
  scopeMode,
  onSearchChange,
  onScopeChange,
  onZoomIn,
  onZoomOut,
  onZoomReset,
}: {
  search: string;
  scopeMode: GraphScopeMode;
  onSearchChange: (val: string) => void;
  onScopeChange: (mode: GraphScopeMode) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
}) {
  const { token } = theme.useToken();
  return (
    <div
      className="cheeses-capsule-bar absolute top-3 left-3 z-10 flex flex-nowrap items-center gap-2 rounded-[10px] px-3 py-1.5"
      style={{
        background: "var(--graph-glass-bg)",
        border: `1px solid ${token.colorBorderSecondary}`,
        backdropFilter: "blur(8px)",
      }}
    >
      <Input
        allowClear
        size="small"
        value={search}
        onChange={(e) => onSearchChange(e.target.value)}
        placeholder="筛选概念或知识域…"
        prefix={<Search aria-hidden="true" style={{ color: token.colorTextQuaternary }} />}
        style={{ width: 170 }}
        aria-label="筛选概念或知识域"
      />
      <Segmented<GraphScopeMode>
        size="small"
        value={scopeMode}
        onChange={onScopeChange}
        options={[
          { label: "全部", value: "all" },
          { label: "仅直接关系", value: "direct" },
        ]}
      />
      <div className="flex items-center gap-1">
        <Tooltip title="放大">
          <Button
            size="small"
            icon={<ZoomIn aria-hidden="true" />}
            aria-label="放大"
            onClick={onZoomIn}
          />
        </Tooltip>
        <Tooltip title="缩小">
          <Button
            size="small"
            icon={<ZoomOut aria-hidden="true" />}
            aria-label="缩小"
            onClick={onZoomOut}
          />
        </Tooltip>
        <Tooltip title="复位视图">
          <Button
            size="small"
            icon={<Maximize2 aria-hidden="true" />}
            aria-label="复位视图"
            onClick={onZoomReset}
          />
        </Tooltip>
      </div>
    </div>
  );
}

function GraphInspectorAside({
  selectedNode,
  relatedLinks,
  onSelectNode,
}: {
  selectedNode: V313GraphNode | null;
  relatedLinks: Array<{ key: string; peerId: string; peerLabel: string; relationLabel: string }>;
  onSelectNode: (id: string) => void;
}) {
  const { token } = theme.useToken();
  return (
    <aside
      className="flex w-[300px] shrink-0 flex-col overflow-y-auto p-4"
      style={{
        background: token.colorBgContainer,
        borderLeft: `1px solid ${token.colorBorderSecondary}`,
      }}
    >
      {selectedNode ? (
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-2">
            <Typography.Title level={5} className="m-0">
              {selectedNode.label}
            </Typography.Title>
            <span
              className="micro shrink-0 rounded px-1.5 py-0.5"
              style={{
                background: token.colorFillQuaternary,
                color: token.colorTextSecondary,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              {selectedNode.domain}
            </span>
          </div>
          <Typography.Paragraph className="m-0" style={{ color: token.colorTextSecondary }}>
            {selectedNode.summary}
          </Typography.Paragraph>
          <div
            className="micro flex items-center justify-between rounded-[8px] px-3 py-2"
            style={{
              background: token.colorBgLayout,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <span style={{ color: token.colorTextTertiary }}>关联证据</span>
            <span className="tabular-nums font-medium">{selectedNode.evidenceCount}</span>
          </div>
          <div>
            <div className="micro mb-2 font-medium" style={{ color: token.colorTextTertiary }}>
              关系列表
            </div>
            <div className="space-y-1.5">
              {relatedLinks.map((link) => (
                <button
                  key={link.key}
                  type="button"
                  onClick={() => link.peerId && onSelectNode(link.peerId)}
                  className="flex w-full cursor-pointer items-center justify-between rounded-[8px] px-3 py-2 text-left transition-colors"
                  style={{
                    background: token.colorBgContainer,
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                >
                  <span style={{ color: token.colorText }}>{link.peerLabel}</span>
                  <span className="micro" style={{ color: token.colorTextTertiary }}>
                    {link.relationLabel}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="点击节点查看详情" />
      )}
    </aside>
  );
}

export function V313GraphScene({ isDark }: { isDark: boolean }) {
  const { token } = theme.useToken();
  const [selectedId, setSelectedId] = useState<string>(V313_GRAPH_NODES[0]?.id ?? "");
  const [search, setSearch] = useState("");
  const [scopeMode, setScopeMode] = useState<GraphScopeMode>("all");
  const [zoom, setZoom] = useState(1);

  const selectedNode = useMemo(
    () => V313_GRAPH_NODES.find((n) => n.id === selectedId) ?? V313_GRAPH_NODES[0] ?? null,
    [selectedId],
  );
  const visibleNodeIds = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matched = new Set(
      V313_GRAPH_NODES.filter(
        (n) => !q || n.label.toLowerCase().includes(q) || n.domain.toLowerCase().includes(q),
      ).map((n) => n.id),
    );
    if (scopeMode === "all" || !selectedNode) return matched;
    const direct = new Set<string>([selectedNode.id]);
    for (const e of V313_GRAPH_EDGES) {
      if (e.from === selectedNode.id) direct.add(e.to);
      if (e.to === selectedNode.id) direct.add(e.from);
    }
    return new Set([...direct].filter((id) => matched.has(id)));
  }, [search, scopeMode, selectedNode]);

  const relatedLinks = useMemo(() => {
    if (!selectedNode) return [];
    const byId = new Map(V313_GRAPH_NODES.map((n) => [n.id, n]));
    return V313_GRAPH_EDGES.filter(
      (e) => e.from === selectedNode.id || e.to === selectedNode.id,
    ).map((e) => {
      const isOut = e.from === selectedNode.id;
      const peer = byId.get(isOut ? e.to : e.from);
      return {
        key: `${e.from}-${e.to}`,
        peerId: peer?.id ?? "",
        peerLabel: peer?.label ?? "",
        relationLabel: isOut ? e.label : `被${e.label}`,
      };
    });
  }, [selectedNode]);

  return (
    <div
      className="flex h-full min-h-0 w-full overflow-hidden"
      style={{ background: token.colorBgContainer }}
      data-graph-theme={isDark ? "dark" : "light"}
      data-testid="v313-graph-scene"
    >
      <div className="relative min-w-0 flex-1 overflow-hidden">
        <GraphToolbar
          search={search}
          scopeMode={scopeMode}
          onSearchChange={setSearch}
          onScopeChange={setScopeMode}
          onZoomIn={() => setZoom((z) => Math.min(1.4, Number((z + 0.15).toFixed(2))))}
          onZoomOut={() => setZoom((z) => Math.max(0.7, Number((z - 0.15).toFixed(2))))}
          onZoomReset={() => setZoom(1)}
        />
        <GraphSvgCanvas
          nodes={V313_GRAPH_NODES}
          edges={V313_GRAPH_EDGES}
          selectedId={selectedNode?.id ?? ""}
          visibleNodeIds={visibleNodeIds}
          zoom={zoom}
          onSelectNode={setSelectedId}
        />
      </div>
      <GraphInspectorAside
        selectedNode={selectedNode}
        relatedLinks={relatedLinks}
        onSelectNode={setSelectedId}
      />
    </div>
  );
}
