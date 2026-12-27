import { toast } from "@/lib/toast";
import { Button, Empty, Input, Segmented, Switch, Table, Tooltip, Typography, theme } from "antd";
import type { ColumnsType } from "antd/es/table";
import { Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { GlossaryDetailDrawer, GlossaryStatusDot } from "./V313GlossaryDrawer";
import { type V313GlossaryItem, V313_DOMAINS, V313_GLOSSARY_ITEMS } from "./v313-demo-data";

type GlossaryViewMode = "table" | "cards";

function buildGlossaryColumns(tertiaryColor: string): ColumnsType<V313GlossaryItem> {
  return [
    {
      title: "概念",
      dataIndex: "name",
      key: "name",
      render: (name: string, record) => (
        <div className="flex items-center gap-2">
          <GlossaryStatusDot freshness={record.freshness} />
          <Typography.Text strong>{name}</Typography.Text>
        </div>
      ),
    },
    { title: "类型", dataIndex: "type", key: "type", width: 100 },
    { title: "知识域", dataIndex: "domain", key: "domain", width: 120 },
    {
      title: "关系",
      dataIndex: "relationsCount",
      key: "relationsCount",
      align: "right",
      width: 72,
      render: (v: number) => <span className="tabular-nums">{v}</span>,
    },
    {
      title: "证据",
      dataIndex: "evidenceCount",
      key: "evidenceCount",
      align: "right",
      width: 72,
      render: (v: number) => <span className="tabular-nums">{v}</span>,
    },
    {
      title: "更新时间",
      dataIndex: "updatedAt",
      key: "updatedAt",
      width: 120,
      render: (val: string) => (
        <span className="micro tabular-nums" style={{ color: tertiaryColor }}>
          {val}
        </span>
      ),
    },
  ];
}

function GlossaryCardGrid({
  items,
  onSelect,
}: { items: V313GlossaryItem[]; onSelect: (id: string) => void }) {
  const { token } = theme.useToken();
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          onClick={() => onSelect(item.id)}
          className="w-full cursor-pointer rounded-[10px] p-3.5 text-left transition-colors"
          style={{
            background: token.colorBgContainer,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <GlossaryStatusDot freshness={item.freshness} />
              <Typography.Text strong className="truncate">
                {item.name}
              </Typography.Text>
            </div>
            <span className="micro shrink-0" style={{ color: token.colorTextTertiary }}>
              {item.type}
            </span>
          </div>
          <Typography.Paragraph
            className="micro mt-2 mb-3"
            style={{ color: token.colorTextSecondary }}
            ellipsis={{ rows: 2 }}
          >
            {item.summary}
          </Typography.Paragraph>
          <div
            className="micro flex items-center justify-between pt-2"
            style={{
              borderTop: `1px solid ${token.colorBorderSecondary}`,
              color: token.colorTextTertiary,
            }}
          >
            <span>{item.domain}</span>
            <span className="tabular-nums">
              关系 {item.relationsCount} · 证据 {item.evidenceCount}
            </span>
          </div>
        </button>
      ))}
    </div>
  );
}

export function V313GlossaryScene({ selectedDomain }: { selectedDomain: string }) {
  const { token } = theme.useToken();
  const [items, setItems] = useState<V313GlossaryItem[]>(V313_GLOSSARY_ITEMS);
  const [keyword, setKeyword] = useState("");
  const [onlyPending, setOnlyPending] = useState(false);
  const [viewMode, setViewMode] = useState<GlossaryViewMode>("table");
  const [activeId, setActiveId] = useState<string | null>(null);

  const resolvedDomainName = useMemo(() => {
    if (!selectedDomain || selectedDomain === "all" || selectedDomain === "全部知识域") return null;
    const found = V313_DOMAINS.find((d) => d.id === selectedDomain || d.name === selectedDomain);
    return found ? found.name : selectedDomain;
  }, [selectedDomain]);

  const filteredItems = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return items.filter((item) => {
      if (resolvedDomainName && item.domain !== resolvedDomainName) return false;
      if (onlyPending && item.freshness === "fresh") return false;
      if (!q) return true;
      return [item.name, item.type, item.domain, item.summary].join(" ").toLowerCase().includes(q);
    });
  }, [items, keyword, onlyPending, resolvedDomainName]);

  const activeItem = useMemo(
    () => items.find((item) => item.id === activeId) ?? null,
    [items, activeId],
  );

  const handleSyncQuote = (id: string) => {
    setItems((prev) =>
      prev.map((item) =>
        item.id === id
          ? { ...item, freshness: "fresh", sourceQuote: item.currentQuote, updatedAt: "刚刚" }
          : item,
      ),
    );
    toast.success("已同步引用，当前内容已是最新");
  };

  const columns = useMemo(
    () => buildGlossaryColumns(token.colorTextTertiary),
    [token.colorTextTertiary],
  );

  return (
    <div
      className="flex h-full min-h-0 w-full flex-col overflow-hidden"
      style={{ background: token.colorBgContainer }}
      data-testid="v313-glossary-scene"
    >
      <div
        className="flex shrink-0 flex-wrap items-center gap-3 px-4 py-3"
        style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        <div className="min-w-[180px] flex-1">
          <Input
            allowClear
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="过滤概念名称、类型或说明…"
            prefix={<Search aria-hidden="true" style={{ color: token.colorTextQuaternary }} />}
            aria-label="过滤概念"
          />
        </div>
        <div className="flex items-center gap-2">
          <span className="micro" style={{ color: token.colorTextSecondary }}>
            仅看待更新
          </span>
          <Switch
            size="small"
            checked={onlyPending}
            onChange={setOnlyPending}
            aria-label="仅看待更新"
          />
        </div>
        <Segmented<GlossaryViewMode>
          value={viewMode}
          onChange={setViewMode}
          options={[
            { label: "表格", value: "table" },
            { label: "卡片", value: "cards" },
          ]}
        />
        <Tooltip title="新建概念">
          <Button
            type="primary"
            icon={<Plus aria-hidden="true" />}
            aria-label="新建概念"
            onClick={() => toast.info("已进入新建概念流程")}
          />
        </Tooltip>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {filteredItems.length === 0 ? (
          <div className="py-12">
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无符合条件的概念" />
          </div>
        ) : viewMode === "table" ? (
          <Table<V313GlossaryItem>
            rowKey="id"
            size="small"
            pagination={false}
            columns={columns}
            dataSource={filteredItems}
            onRow={(record) => ({
              className: "cursor-pointer",
              onClick: () => setActiveId(record.id),
            })}
          />
        ) : (
          <GlossaryCardGrid items={filteredItems} onSelect={setActiveId} />
        )}
      </div>

      <GlossaryDetailDrawer
        item={activeItem}
        onClose={() => setActiveId(null)}
        onSyncQuote={handleSyncQuote}
      />
    </div>
  );
}
