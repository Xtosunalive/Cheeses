import { getConceptPaletteVars } from "@/lib/concept-palette";
import { toast } from "@/lib/toast";
import { Button, Dropdown, Popover, Tooltip, Typography, theme } from "antd";
import { ArrowLeft, BookmarkPlus, Code, ListOrdered, MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { ConceptFloatingCard } from "./V313ConceptFloatingCard";
import { V313ReaderRightPanel } from "./V313ReaderRightPanel";
import {
  type V313ConceptMention,
  type V313DocTreeItem,
  type V313ReaderLine,
  V313_DOC_DIRS,
  V313_READER_LINES,
  V313_READER_MENTIONS,
} from "./v313-demo-data";

function resolveDoc(activeDocId: string): V313DocTreeItem {
  for (const dir of V313_DOC_DIRS) {
    const found = dir.docs.find((d) => d.id === activeDocId);
    if (found) return found;
  }
  return V313_DOC_DIRS[0].docs[0];
}

function ReaderToolbar(props: {
  isSource: boolean;
  showLines: boolean;
  quickStash: boolean;
  onBack: () => void;
  onToggleSource: () => void;
  onToggleLines: () => void;
  onToggleStash: () => void;
}) {
  const { token } = theme.useToken();
  const activeStyle = (on: boolean) =>
    on ? { background: token.colorFillSecondary, color: token.colorPrimary } : undefined;
  return (
    <div
      className="flex h-12 shrink-0 items-center justify-between px-4"
      style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
    >
      <Tooltip title="返回">
        <Button
          type="text"
          shape="circle"
          aria-label="返回"
          icon={<ArrowLeft />}
          onClick={props.onBack}
        />
      </Tooltip>
      <div className="flex items-center gap-1">
        <Tooltip title={props.isSource ? "阅读视图" : "源码视图"}>
          <Button
            type="text"
            shape="circle"
            aria-label="源码视图"
            icon={<Code />}
            style={activeStyle(props.isSource)}
            onClick={props.onToggleSource}
          />
        </Tooltip>
        <Tooltip title={props.showLines ? "隐藏行号" : "显示行号"}>
          <Button
            type="text"
            shape="circle"
            aria-label="显示行号"
            icon={<ListOrdered />}
            style={activeStyle(props.showLines)}
            onClick={props.onToggleLines}
          />
        </Tooltip>
        <Tooltip title={props.quickStash ? "关闭快速收录" : "开启快速收录"}>
          <Button
            type="text"
            shape="circle"
            aria-label="快速收录开关"
            icon={<BookmarkPlus />}
            style={activeStyle(props.quickStash)}
            onClick={props.onToggleStash}
          />
        </Tooltip>
        <Dropdown
          trigger={["click"]}
          menu={{
            items: [
              { key: "copy", label: "复制文档路径" },
              { key: "refresh", label: "刷新概念匹配" },
            ],
            onClick: ({ key }) =>
              toast.success(key === "copy" ? "已复制文档路径" : "已刷新概念匹配"),
          }}
        >
          <Tooltip title="更多">
            <Button type="text" shape="circle" aria-label="更多" icon={<MoreHorizontal />} />
          </Tooltip>
        </Dropdown>
      </div>
    </div>
  );
}

function ReaderLineItem(props: {
  line: V313ReaderLine;
  mention?: V313ConceptMention;
  showLines: boolean;
  isSource: boolean;
  highlighted: boolean;
  cardOpen: boolean;
  onSelectLine: (n: number) => void;
  onOpenCard: (id: string) => void;
  onCloseCard: () => void;
  onOpenGraph: () => void;
  onRemove: (id: string) => void;
  onSaveSummary: (id: string, summary: string) => void;
}) {
  const { token } = theme.useToken();
  const palette = props.mention ? getConceptPaletteVars(props.mention.paletteIndex) : null;
  const { line, mention } = props;

  const renderBody = () => {
    if (props.isSource) {
      return (
        <code className="font-mono whitespace-pre-wrap" style={{ color: token.colorText }}>
          {line.kind === "h2" ? `## ${line.text}` : line.text}
        </code>
      );
    }
    if (line.kind === "h2")
      return (
        <Typography.Title level={4} className="mb-1 mt-4">
          {line.text}
        </Typography.Title>
      );
    if (!mention || !line.highlightTerm || !palette)
      return <span style={{ color: token.colorText }}>{line.text}</span>;
    const idx = line.text.indexOf(line.highlightTerm);
    if (idx < 0) return <span style={{ color: token.colorText }}>{line.text}</span>;
    return (
      <span style={{ color: token.colorText }}>
        {line.text.slice(0, idx)}
        <Popover
          trigger={["click"]}
          placement="bottomLeft"
          open={props.cardOpen}
          destroyOnHidden
          onOpenChange={(visible) => {
            if (visible) props.onOpenCard(mention.id);
            else props.onCloseCard();
          }}
          content={
            <ConceptFloatingCard
              mention={mention}
              onClose={props.onCloseCard}
              onOpenGraph={props.onOpenGraph}
              onRemove={props.onRemove}
              onSaveSummary={props.onSaveSummary}
            />
          }
        >
          <button
            type="button"
            className="mx-0.5 inline cursor-pointer rounded px-1.5 py-0.5 transition-colors"
            style={{
              background: props.cardOpen ? palette.activeBg : palette.bg,
              border: `1px solid ${palette.border}`,
              color: palette.text,
            }}
            onClick={(e) => {
              e.stopPropagation();
            }}
          >
            {line.highlightTerm}
          </button>
        </Popover>
        {line.text.slice(idx + line.highlightTerm.length)}
      </span>
    );
  };

  return (
    <div
      className="cursor-pointer rounded px-2 py-1.5 transition-colors"
      style={
        props.highlighted ? { background: palette?.line ?? token.colorFillTertiary } : undefined
      }
      onClick={() => props.onSelectLine(line.lineNo)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          props.onSelectLine(line.lineNo);
        }
      }}
    >
      <div className="flex items-start gap-3">
        {props.showLines ? (
          <span
            className="micro w-7 shrink-0 select-none pt-0.5 text-right font-mono tabular-nums"
            style={{ color: token.colorTextQuaternary }}
          >
            {line.lineNo}
          </span>
        ) : null}
        <div className="min-w-0 flex-1">{renderBody()}</div>
      </div>
    </div>
  );
}

export function V313ReaderScene({
  activeDocId,
  onBackToSources,
  onOpenGraph,
}: { activeDocId: string; onBackToSources: () => void; onOpenGraph: () => void }) {
  const { token } = theme.useToken();
  const doc = resolveDoc(activeDocId);
  const [mentions, setMentions] = useState<V313ConceptMention[]>(() => V313_READER_MENTIONS);
  const [isSource, setIsSource] = useState(false);
  const [showLines, setShowLines] = useState(false);
  const [quickStash, setQuickStash] = useState(false);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [openCardId, setOpenCardId] = useState<string | null>(null);
  const [selectedLineNo, setSelectedLineNo] = useState<number | null>(null);
  const [highlightedLineNo, setHighlightedLineNo] = useState<number | null>(null);
  const isChecked = checkedIds.includes(doc.id);
  const mentionMap = new Map(mentions.map((m) => [m.id, m]));

  return (
    <div className="flex h-full min-h-0 w-full" style={{ background: token.colorBgContainer }}>
      <div className="flex min-w-0 flex-1 flex-col">
        <ReaderToolbar
          isSource={isSource}
          showLines={showLines}
          quickStash={quickStash}
          onBack={onBackToSources}
          onToggleSource={() => setIsSource((v) => !v)}
          onToggleLines={() => setShowLines((v) => !v)}
          onToggleStash={() => setQuickStash((v) => !v)}
        />
        <div className="flex-1 overflow-y-auto px-8 py-6">
          <div className="mx-auto max-w-[740px]">
            {doc.changed ? (
              <div
                className="mb-5 flex items-center justify-between gap-3 px-3.5 py-2"
                style={{ background: token.colorFillQuaternary, borderRadius: token.borderRadius }}
              >
                <span style={{ color: token.colorTextSecondary }}>
                  {isChecked ? "已核对原文改动" : "原文有改动"}
                </span>
                <Button
                  size="small"
                  onClick={() => {
                    setCheckedIds((p) =>
                      isChecked ? p.filter((i) => i !== doc.id) : [...p, doc.id],
                    );
                    toast.success(isChecked ? "已恢复待核对提示" : "已核对原文改动");
                  }}
                >
                  {isChecked ? "撤销核对" : "核对改动"}
                </Button>
              </div>
            ) : null}
            <Typography.Title level={3} className="m-0">
              {doc.title}
            </Typography.Title>
            <div
              className="micro mb-6 mt-2 flex flex-wrap items-center gap-3"
              style={{ color: token.colorTextTertiary }}
            >
              <span>林知远</span>
              <span>更新于 {doc.updatedAt}</span>
              <span>{doc.dir}</span>
            </div>
            {selectedLineNo !== null || quickStash ? (
              <div
                className="mb-5 flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                style={{
                  background: token.colorFillQuaternary,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  borderRadius: token.borderRadius,
                }}
              >
                <span className="micro" style={{ color: token.colorTextTertiary }}>
                  {selectedLineNo !== null
                    ? `已选第 ${selectedLineNo} 行`
                    : "快速收录已开启（点击正文行提取概念或暂存）"}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button size="small" onClick={() => toast.success("已新建概念草稿")}>
                    新建概念
                  </Button>
                  <Button size="small" onClick={() => toast.success("已关联到现有概念")}>
                    关联已有
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    onClick={() => toast.success("已暂存所选内容")}
                  >
                    暂存
                  </Button>
                </div>
              </div>
            ) : null}
            <div className="space-y-1.5">
              {V313_READER_LINES.map((line) => (
                <ReaderLineItem
                  key={line.lineNo}
                  line={line}
                  mention={line.conceptId ? mentionMap.get(line.conceptId) : undefined}
                  showLines={showLines}
                  isSource={isSource}
                  highlighted={highlightedLineNo === line.lineNo}
                  cardOpen={Boolean(line.conceptId && openCardId === line.conceptId)}
                  onSelectLine={setSelectedLineNo}
                  onOpenCard={setOpenCardId}
                  onCloseCard={() => setOpenCardId(null)}
                  onOpenGraph={onOpenGraph}
                  onRemove={(id) => {
                    setMentions((p) => p.filter((m) => m.id !== id));
                    setOpenCardId(null);
                    toast.success("已移除概念关联");
                  }}
                  onSaveSummary={(id, summary) => {
                    setMentions((p) => p.map((m) => (m.id === id ? { ...m, summary } : m)));
                    toast.success("已更新概念定义");
                  }}
                />
              ))}
            </div>
          </div>
        </div>
      </div>

      <V313ReaderRightPanel
        doc={doc}
        mentions={mentions}
        highlightedLineNo={highlightedLineNo}
        onLocateLine={setHighlightedLineNo}
        onCreateConcept={() => toast.success("已新建概念草稿")}
      />
    </div>
  );
}
