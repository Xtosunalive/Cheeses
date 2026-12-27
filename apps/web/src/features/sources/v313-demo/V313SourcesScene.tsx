import { toast } from "@/lib/toast";
import { Button, Popconfirm, Segmented, Table, Typography, theme } from "antd";
import type { ColumnsType } from "antd/es/table";
import { FileText, FolderX, RefreshCw } from "lucide-react";
import { useState } from "react";
import {
  type V313DocTreeItem,
  type V313ExcludedDirItem,
  V313_DOC_DIRS,
  V313_EXCLUDED_DIRS,
  V313_PROBLEM_FILES,
} from "./v313-demo-data";

type SourcesTab = "overview" | "problems" | "excluded";

const ALL_DOCS: V313DocTreeItem[] = V313_DOC_DIRS.flatMap((dir) => [...dir.docs]);

function OverviewPanel({
  pendingDocs,
  onConfirmDoc,
  onOpenDoc,
}: {
  pendingDocs: V313DocTreeItem[];
  onConfirmDoc: (docId: string) => void;
  onOpenDoc: (docId: string) => void;
}) {
  const { token } = theme.useToken();
  const metrics = [
    { label: "全部文档", value: 1284, warning: false },
    { label: "待核对", value: pendingDocs.length, warning: pendingDocs.length > 0 },
    { label: "问题文件", value: V313_PROBLEM_FILES.length, warning: false },
  ];

  const columns: ColumnsType<V313DocTreeItem> = [
    {
      title: "文档",
      dataIndex: "title",
      key: "title",
      render: (title: string, row) => (
        <Button type="link" size="small" className="px-0" onClick={() => onOpenDoc(row.id)}>
          {title}
        </Button>
      ),
    },
    { title: "目录", dataIndex: "dir", key: "dir" },
    {
      title: "更新时间",
      dataIndex: "updatedAt",
      key: "updatedAt",
      render: (v: string) => (
        <span className="micro font-mono tabular-nums" style={{ color: token.colorTextTertiary }}>
          {v}
        </span>
      ),
    },
    {
      title: "操作",
      key: "action",
      align: "right",
      render: (_v, row) => (
        <Button size="small" onClick={() => onConfirmDoc(row.id)}>
          核对改动
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-3 gap-4">
        {metrics.map((m) => (
          <div
            key={m.label}
            className="px-4 py-3.5"
            style={{
              background: token.colorBgContainer,
              border: `1px solid ${token.colorBorderSecondary}`,
              borderRadius: token.borderRadiusLG,
            }}
          >
            <div className="micro" style={{ color: token.colorTextTertiary }}>
              {m.label}
            </div>
            <Typography.Title
              level={3}
              className="m-0 mt-1 font-mono tabular-nums"
              style={{ color: m.warning ? token.colorWarning : token.colorText }}
            >
              {m.value}
            </Typography.Title>
          </div>
        ))}
      </div>

      <section className="space-y-2.5">
        <Typography.Text strong>待核对文档</Typography.Text>
        <Table<V313DocTreeItem>
          size="small"
          rowKey="id"
          pagination={false}
          columns={columns}
          dataSource={pendingDocs}
          locale={{ emptyText: "暂无待核对文档" }}
        />
      </section>

      <section className="space-y-2.5">
        <Typography.Text strong>最近阅读</Typography.Text>
        <div
          style={{
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: token.borderRadiusLG,
          }}
        >
          {ALL_DOCS.map((doc, idx) => (
            <button
              key={doc.id}
              type="button"
              className="flex w-full cursor-pointer items-center justify-between gap-3 border-0 bg-transparent px-4 py-2.5 text-left transition-colors"
              style={idx > 0 ? { borderTop: `1px solid ${token.colorBorderSecondary}` } : undefined}
              onClick={() => onOpenDoc(doc.id)}
            >
              <span className="flex min-w-0 items-center gap-2">
                <FileText />
                <span className="truncate" style={{ color: token.colorText }}>
                  {doc.title}
                </span>
                <span className="micro" style={{ color: token.colorTextTertiary }}>
                  {doc.dir}
                </span>
              </span>
              <span
                className="micro shrink-0 font-mono tabular-nums"
                style={{ color: token.colorTextTertiary }}
              >
                {doc.updatedAt}
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

function ProblemFilesPanel({ onOpenDoc }: { onOpenDoc: (docId: string) => void }) {
  const { token } = theme.useToken();
  type ProblemRow = (typeof V313_PROBLEM_FILES)[number];

  const columns: ColumnsType<ProblemRow> = [
    {
      title: "文件路径",
      dataIndex: "path",
      key: "path",
      render: (v: string) => <span style={{ color: token.colorText }}>{v}</span>,
    },
    {
      title: "问题类型",
      dataIndex: "issueType",
      key: "issueType",
      render: (v: string) => (
        <span
          className="micro rounded px-2 py-0.5"
          style={{
            background: token.colorFillQuaternary,
            border: `1px solid ${token.colorBorderSecondary}`,
            color: token.colorTextSecondary,
          }}
        >
          {v}
        </span>
      ),
    },
    { title: "说明", dataIndex: "detail", key: "detail" },
    {
      title: "行定位",
      dataIndex: "lineNo",
      key: "lineNo",
      render: (lineNo: number, row) => (
        <Button
          type="link"
          size="small"
          className="px-0 font-mono tabular-nums"
          onClick={() => onOpenDoc(row.issueType === "敏感信息" ? "doc-sync" : "doc-hybrid")}
        >
          第 {lineNo} 行
        </Button>
      ),
    },
    {
      title: "发现时间",
      dataIndex: "updatedAt",
      key: "updatedAt",
      render: (v: string) => (
        <span className="micro font-mono tabular-nums" style={{ color: token.colorTextTertiary }}>
          {v}
        </span>
      ),
    },
  ];

  return (
    <Table<ProblemRow>
      size="small"
      rowKey="id"
      pagination={false}
      columns={columns}
      dataSource={[...V313_PROBLEM_FILES]}
    />
  );
}

function ExcludedDirsPanel({
  excludedDirs,
  onRestoreDir,
}: { excludedDirs: V313ExcludedDirItem[]; onRestoreDir: (id: string) => void }) {
  const { token } = theme.useToken();
  if (excludedDirs.length === 0) {
    return (
      <div
        className="px-4 py-8 text-center"
        style={{
          border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: token.borderRadiusLG,
          color: token.colorTextTertiary,
        }}
      >
        暂无已排除目录
      </div>
    );
  }
  return (
    <div
      style={{
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
      }}
    >
      {excludedDirs.map((item, idx) => (
        <div
          key={item.id}
          className="flex items-center justify-between gap-4 px-4 py-3"
          style={idx > 0 ? { borderTop: `1px solid ${token.colorBorderSecondary}` } : undefined}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <FolderX />
            <div className="min-w-0">
              <div className="truncate font-mono" style={{ color: token.colorText }}>
                {item.path}
              </div>
              <div className="micro" style={{ color: token.colorTextTertiary }}>
                {item.reason} · {item.docCount} 篇
              </div>
            </div>
          </div>
          <Popconfirm
            title="确认恢复该目录索引？"
            description="恢复后将重新扫描并纳入本地知识库。"
            okText="恢复"
            cancelText="取消"
            onConfirm={() => onRestoreDir(item.id)}
          >
            <Button size="small">恢复索引</Button>
          </Popconfirm>
        </div>
      ))}
    </div>
  );
}

export function V313SourcesScene({ onOpenDoc }: { onOpenDoc: (docId: string) => void }) {
  const { token } = theme.useToken();
  const [activeTab, setActiveTab] = useState<SourcesTab>("overview");
  const [pendingDocs, setPendingDocs] = useState<V313DocTreeItem[]>(() =>
    ALL_DOCS.filter((doc) => doc.changed),
  );
  const [excludedDirs, setExcludedDirs] = useState<V313ExcludedDirItem[]>(() => V313_EXCLUDED_DIRS);
  const [scanning, setScanning] = useState(false);

  const handleScanNow = () => {
    setScanning(true);
    window.setTimeout(() => {
      setScanning(false);
      toast.success("目录扫描完成，当前索引已是最新");
    }, 300);
  };

  const handleConfirmDoc = (docId: string) => {
    setPendingDocs((prev) => prev.filter((doc) => doc.id !== docId));
    toast.success("已核对原文改动");
  };

  const handleRestoreDir = (id: string) => {
    const target = excludedDirs.find((item) => item.id === id);
    setExcludedDirs((prev) => prev.filter((item) => item.id !== id));
    toast.success(target ? `已恢复目录「${target.path}」` : "已恢复目录索引");
  };

  return (
    <div
      className="h-full overflow-y-auto px-6 py-5"
      style={{ background: token.colorBgContainer }}
    >
      <div className="mx-auto max-w-[960px] space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Segmented<SourcesTab>
            value={activeTab}
            onChange={setActiveTab}
            options={[
              { label: "总览", value: "overview" },
              { label: "问题文件", value: "problems" },
              { label: "已排除目录", value: "excluded" },
            ]}
          />
          <Button icon={<RefreshCw />} loading={scanning} onClick={handleScanNow}>
            立即扫描
          </Button>
        </div>
        {activeTab === "overview" ? (
          <OverviewPanel
            pendingDocs={pendingDocs}
            onConfirmDoc={handleConfirmDoc}
            onOpenDoc={onOpenDoc}
          />
        ) : null}
        {activeTab === "problems" ? <ProblemFilesPanel onOpenDoc={onOpenDoc} /> : null}
        {activeTab === "excluded" ? (
          <ExcludedDirsPanel excludedDirs={excludedDirs} onRestoreDir={handleRestoreDir} />
        ) : null}
      </div>
    </div>
  );
}
