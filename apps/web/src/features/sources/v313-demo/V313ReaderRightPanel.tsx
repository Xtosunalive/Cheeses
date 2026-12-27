import { Button, Tooltip, Typography, theme } from "antd";
import { BookOpen, Link2, Plus, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import type { V313ConceptMention, V313DocTreeItem } from "./v313-demo-data";

type RightTab = "concepts" | "properties" | "references";

const REF_ITEMS = [
  { title: "BM25 词法索引", dir: "本文引用", ln: 4 },
  { title: "RRF 倒数排名融合", dir: "本文引用", ln: 12 },
  { title: "知识域权限边界", dir: "本文引用", ln: 16 },
  { title: "BM25 词法索引调优", dir: "反向引用", ln: 6 },
  { title: "离线评测集构建", dir: "反向引用", ln: 9 },
];

const MODE_ICONS: Array<{ key: RightTab; label: string; icon: typeof BookOpen }> = [
  { key: "concepts", label: "本文概念", icon: BookOpen },
  { key: "properties", label: "属性", icon: SlidersHorizontal },
  { key: "references", label: "引用", icon: Link2 },
];

function RightConceptsList(props: {
  mentions: V313ConceptMention[];
  expandedId: string | null;
  highlightedLineNo: number | null;
  onToggleExpand: (id: string) => void;
  onLocateLine: (lineNo: number) => void;
}) {
  const { token } = theme.useToken();
  return (
    <div className="space-y-1">
      {props.mentions.map((item) => {
        const expanded = props.expandedId === item.id;
        return (
          <div
            key={item.id}
            className="rounded-md px-2 py-1.5"
            style={expanded ? { background: token.colorFillQuaternary } : undefined}
          >
            <button
              type="button"
              className="flex w-full cursor-pointer items-center justify-between gap-2 border-0 bg-transparent p-0 text-left"
              onClick={() => props.onToggleExpand(item.id)}
            >
              <span className="flex min-w-0 items-center gap-2">
                {item.status === "pending" ? (
                  <span
                    aria-label="待补全"
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: token.colorWarning }}
                  />
                ) : null}
                <span className="truncate" style={{ color: token.colorText }}>
                  {item.name}
                </span>
              </span>
              {!expanded ? (
                <span
                  className="micro shrink-0 font-mono tabular-nums"
                  style={{ color: token.colorTextTertiary }}
                >
                  {item.lines.length} 处
                </span>
              ) : null}
            </button>
            {expanded ? (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {item.lines.map((ln) => (
                  <Button
                    key={ln}
                    size="small"
                    type={props.highlightedLineNo === ln ? "primary" : "default"}
                    onClick={() => props.onLocateLine(ln)}
                  >
                    第 {ln} 行
                  </Button>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function RightMetaPanel(props: {
  doc: V313DocTreeItem;
  tab: "properties" | "references";
  onLocateLine: (ln: number) => void;
}) {
  const { token } = theme.useToken();
  if (props.tab === "properties") {
    const rows = [
      { k: "作者", v: "林知远" },
      { k: "更新时间", v: props.doc.updatedAt },
      { k: "所属知识域", v: props.doc.dir },
      { k: "来源格式", v: "Markdown" },
    ];
    return (
      <div className="space-y-2">
        {rows.map((r) => (
          <div
            key={r.k}
            className="flex items-center justify-between gap-2 py-1"
            style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
          >
            <span className="micro" style={{ color: token.colorTextTertiary }}>
              {r.k}
            </span>
            <span style={{ color: token.colorText }}>{r.v}</span>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      {REF_ITEMS.map((r) => (
        <button
          key={`${r.title}-${r.ln}`}
          type="button"
          className="flex w-full cursor-pointer items-center justify-between gap-2 border-0 bg-transparent px-2 py-1.5 text-left"
          style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
          onClick={() => props.onLocateLine(r.ln)}
        >
          <div className="min-w-0 flex-1">
            <div className="truncate" style={{ color: token.colorText }}>
              {r.title}
            </div>
            <div className="micro" style={{ color: token.colorTextTertiary }}>
              {r.dir}
            </div>
          </div>
          <span className="micro font-mono tabular-nums" style={{ color: token.colorTextTertiary }}>
            第 {r.ln} 行
          </span>
        </button>
      ))}
    </div>
  );
}

export function V313ReaderRightPanel(props: {
  doc: V313DocTreeItem;
  mentions: V313ConceptMention[];
  highlightedLineNo: number | null;
  onLocateLine: (lineNo: number) => void;
  onCreateConcept: () => void;
}) {
  const { token } = theme.useToken();
  const [tab, setTab] = useState<RightTab>("concepts");
  const [expandedId, setExpandedId] = useState<string | null>("c-hybrid");
  const headerTitle =
    tab === "concepts"
      ? `本文概念 ${props.mentions.length}`
      : tab === "properties"
        ? "属性"
        : "引用";

  return (
    <aside
      className="flex h-full shrink-0 flex-col"
      style={{
        width: 300,
        borderLeft: `1px solid ${token.colorBorderSecondary}`,
        background: token.colorBgContainer,
      }}
    >
      <div
        className="flex h-12 shrink-0 items-center justify-between px-4"
        style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        <Typography.Text strong className="tabular-nums">
          {headerTitle}
        </Typography.Text>
        <div className="flex items-center gap-1">
          {tab === "concepts" ? (
            <Tooltip title="新建概念">
              <Button
                type="text"
                size="small"
                shape="circle"
                aria-label="新建概念"
                icon={<Plus />}
                onClick={props.onCreateConcept}
              />
            </Tooltip>
          ) : null}
          {MODE_ICONS.map((m) => {
            const Icon = m.icon;
            return (
              <Tooltip key={m.key} title={m.label}>
                <Button
                  type="text"
                  size="small"
                  shape="circle"
                  aria-label={m.label}
                  icon={<Icon />}
                  style={
                    tab === m.key
                      ? { background: token.colorFillSecondary, color: token.colorPrimary }
                      : undefined
                  }
                  onClick={() => setTab(m.key)}
                />
              </Tooltip>
            );
          })}
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-4">
        {tab === "concepts" ? (
          <RightConceptsList
            mentions={props.mentions}
            expandedId={expandedId}
            highlightedLineNo={props.highlightedLineNo}
            onToggleExpand={(id) => setExpandedId((p) => (p === id ? null : id))}
            onLocateLine={props.onLocateLine}
          />
        ) : (
          <RightMetaPanel doc={props.doc} tab={tab} onLocateLine={props.onLocateLine} />
        )}
      </div>
    </aside>
  );
}
