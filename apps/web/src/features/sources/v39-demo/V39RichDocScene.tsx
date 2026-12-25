import * as Antd from "antd";
import {
  ArrowDownLeft,
  ArrowUpRight,
  BookOpen,
  Code2,
  Eye,
  Search,
  ShieldAlert,
} from "lucide-react";
import { type JSX, type ReactNode, useState } from "react";
import * as D from "./v39-demo-data";

const { Alert, Button, Card, Divider, Popover, Segmented, Space, Switch, Typography, theme } = Antd;
const { Title, Text, Paragraph, Link } = Typography;
type Styles = ReturnType<typeof D.buildSceneStyles>;

function ConceptPill({ name }: { readonly name: string }): JSX.Element {
  const s = D.buildSceneStyles(theme.useToken().token);
  const entry = D.DEMO_PENDING_KEPT.find((item) => item.name === name);
  const pop = (
    <div style={s.pop}>
      <Space size={6}>
        <span style={entry?.hasL0 ? s.dotOk : s.dotWarn} />
        <Text strong>{name}</Text>
      </Space>
      <Text type="secondary">
        {entry?.l0 ?? "暂无 L0 摘要，可在划选后一键预填原段生成。"}（L{entry?.lineNo ?? 3}）
      </Text>
    </div>
  );
  return (
    <Popover content={pop} trigger={["hover", "click"]} placement="top">
      <span style={s.pill}>
        <BookOpen />
        [[{name}]]
      </span>
    </Popover>
  );
}

function slot(
  n: number,
  show: boolean,
  focused: number | null,
  node: ReactNode,
  s: Styles,
): JSX.Element {
  return (
    <div key={n} data-line-no={n} style={focused === n ? s.rowHi : s.rowPlain}>
      {show ? (
        <Text type="secondary" className="micro tabular-nums select-none">
          {n}
        </Text>
      ) : null}
      <div style={{ flex: 1, minWidth: 0 }}>{node}</div>
    </div>
  );
}

interface BodyProps {
  readonly show: boolean;
  readonly focused: number | null;
  readonly s: Styles;
  readonly hiBg: string;
}

function RichPreviewBody({ show, focused, s, hiBg }: BodyProps): JSX.Element {
  const hi = (n: number) => (focused === n ? { backgroundColor: hiBg } : undefined);
  const tr = (n: number) => ({ "data-line-no": n, "data-end-line": n, style: hi(n) });
  const line = (n: number, node: ReactNode) => slot(n, show, focused, node, s);
  const h = (n: number, level: 2 | 3 | 4, text: string) =>
    line(
      n,
      <Title level={level} style={s.m0}>
        {text}
      </Title>,
    );
  const p3 = (
    <Paragraph style={s.m0}>
      本文记录现场打印队列的 <strong>去重机制</strong> 与 <ConceptPill name="幂等键" />{" "}
      设计，关联文档见 <span style={s.docPill}>[[打印队列#幂等键]]</span> 与外链{" "}
      <Link href="https://example.com/ops" target="_blank" rel="noreferrer">
        运维手册
      </Link>
      （安全降级：
      <Text type="secondary" delete title="已拦截 javascript:alert(1)">
        <ShieldAlert /> 危险脚本
      </Text>
      ）。
    </Paragraph>
  );
  return (
    <div style={s.col8}>
      {h(1, 2, "排练厅出票幂等与退避策略")}
      {line(3, p3)}
      {h(5, 3, "重试窗口与策略矩阵")}
      {h(7, 4, "参数对照")}
      <table style={s.table}>
        <thead>
          <tr {...tr(9)}>
            {["策略项", "默认值", "说明"].map((col) => (
              <th key={col} style={s.th}>
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {D.DEMO_TABLE_ROWS.map((r) => (
            <tr key={r.lineNo} {...tr(r.lineNo)}>
              <td style={s.cell}>{r.isConcept ? <ConceptPill name={r.col1} /> : r.col1}</td>
              <td style={s.cell}>{r.col2}</td>
              <td style={s.cell}>{r.col3}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {D.DEMO_CALLOUTS.map((c) => (
        <div key={c.lineNo} data-line-no={c.lineNo} style={c.kind === "note" ? s.note : s.warn}>
          <Text strong>{c.title}</Text>
          <div data-line-no={c.bodyLine} style={hi(c.bodyLine)}>
            <Text>{c.text}</Text>
          </div>
        </div>
      ))}
      {h(20, 4, "执行清单")}
      <ul style={s.m0}>
        {D.DEMO_LIST_ITEMS.map((i) => (
          <li key={i.lineNo} data-line-no={i.lineNo}>
            {i.kind === "task" ? <input type="checkbox" checked={i.checked} readOnly /> : null}{" "}
            {i.text} {i.code ? <code>{i.code}</code> : null}
          </li>
        ))}
      </ul>
      <ol style={s.m0}>
        <li data-line-no={26}>计算批次摘要</li>
        <li data-line-no={27}>命中缓存则跳过打印</li>
      </ol>
      <pre style={s.pre}>
        {D.DEMO_CODE_LINES.map((c) => (
          <span key={c.lineNo} data-line-no={c.lineNo} style={s.block}>
            {c.text}
          </span>
        ))}
      </pre>
    </div>
  );
}

export function V39RichDocScene({
  onOpenCreateWithL0,
}: {
  onOpenCreateWithL0?: (selectedText: string, lineNo: number, l0: string | null) => void;
}): JSX.Element {
  const { token } = theme.useToken();
  const s = D.buildSceneStyles(token);
  const [viewMode, setViewMode] = useState<"preview" | "source">("preview");
  const [showLines, setShowLines] = useState(true);
  const [focused, setFocused] = useState<number | null>(null);
  const [draft, setDraft] = useState<{ text: string; lineNo: number } | null>(null);

  const handleCreate = () => {
    if (!draft) return;
    onOpenCreateWithL0?.(draft.text, draft.lineNo, D.DEMO_L0_PREFILL_SUMMARY);
    setDraft(null);
    window.getSelection()?.removeAllRanges();
  };

  const focusBtn = (n: number, label: string) => (
    <Button
      size="small"
      type={focused === n ? "primary" : "default"}
      icon={<Search />}
      onClick={() => setFocused((p) => (p === n ? null : n))}
    >
      {label}
    </Button>
  );
  const refRow = (key: string, icon: ReactNode, doc: string, sub: string) => (
    <div key={key} style={s.sideItem}>
      <Space size={6}>
        {icon}
        <Text strong>{doc}</Text>
      </Space>
      <Text type="secondary" className="micro" style={s.block}>
        {sub}
      </Text>
    </div>
  );

  const seg = (label: string, value: string, icon: ReactNode) => ({ label, value, icon });
  const createBtn = (
    <Button size="small" type="primary" onClick={handleCreate}>
      新建概念（预填 L0）
    </Button>
  );

  return (
    <div style={s.col12}>
      <Card size="small" style={s.card}>
        <div style={s.row}>
          <Space size={10}>
            <Segmented
              value={viewMode}
              onChange={(v) => setViewMode(v as "preview" | "source")}
              options={[
                seg("实时预览", "preview", <Eye />),
                seg("Markdown 源码", "source", <Code2 />),
              ]}
            />
            <Switch size="small" checked={showLines} onChange={setShowLines} />
            <Text type="secondary">行号</Text>
          </Space>
          <Space size={8} wrap>
            {focusBtn(12, "命中表格 L12")}
            {focusBtn(18, "命中 Callout L18")}
          </Space>
        </div>
      </Card>
      {draft ? (
        <Alert
          type="info"
          showIcon
          closable
          onClose={() => setDraft(null)}
          message={`划选「${draft.text}」（L${draft.lineNo}）`}
          action={createBtn}
        />
      ) : null}
      <div style={s.flexTop}>
        <div
          onMouseUp={() => setDraft(D.extractSelectionDraft(window.getSelection()))}
          style={s.docBox}
        >
          <Text type="secondary" className="micro">
            {D.DEMO_DOC_PATH}
          </Text>
          {viewMode === "source" ? (
            <pre style={s.pre}>
              {D.DEMO_RAW_LINES.map((l) =>
                slot(l.lineNo, showLines, focused, <code>{l.text || " "}</code>, s),
              )}
            </pre>
          ) : (
            <RichPreviewBody show={showLines} focused={focused} s={s} hiBg={token.colorWarningBg} />
          )}
        </div>
        <Card
          size="small"
          title="自然引用"
          extra={
            <Text type="secondary" className="micro">
              本文引用 2 处 · 反向引用 1 篇
            </Text>
          }
          style={s.side}
        >
          <div style={s.col8}>
            <Text type="secondary" className="micro">
              本文引用（文档互链归回自然引用层）
            </Text>
            {D.DEMO_NATURAL_REFERENCES.outgoing.map((i) =>
              refRow(`${i.doc}-${i.lineNo}`, <ArrowUpRight />, i.doc, `${i.target} · L${i.lineNo}`),
            )}
            <Divider style={s.m0} />
            <Text type="secondary" className="micro">
              反向引用
            </Text>
            {D.DEMO_NATURAL_REFERENCES.incoming.map((i) =>
              refRow(i.doc, <ArrowDownLeft />, i.doc, `${i.excerpt}（L${i.lineNo}）`),
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
