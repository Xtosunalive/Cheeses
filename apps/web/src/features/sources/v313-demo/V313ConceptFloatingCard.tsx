import { toast } from "@/lib/toast";
import { Button, Input, Popconfirm, Tooltip, Typography, theme } from "antd";
import { ArrowUpRight, Check, Minus, Pencil, Share2, X } from "lucide-react";
import { useState } from "react";
import type { V313ConceptMention } from "./v313-demo-data";

export function ConceptFloatingCard(props: {
  mention: V313ConceptMention;
  onClose: () => void;
  onOpenGraph: () => void;
  onRemove: (id: string) => void;
  onSaveSummary: (id: string, summary: string) => void;
}) {
  const { token } = theme.useToken();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(props.mention.summary);
  return (
    <div
      className="w-[340px] max-w-[85vw]"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-start justify-between gap-2">
        <Typography.Title level={4} className="m-0">
          {props.mention.name}
        </Typography.Title>
        <div className="flex shrink-0 items-center gap-1">
          <Tooltip title="编辑">
            <Button
              type="text"
              size="small"
              shape="circle"
              aria-label="编辑"
              icon={<Pencil />}
              onClick={() => {
                setDraft(props.mention.summary);
                setEditing((v) => !v);
              }}
            />
          </Tooltip>
          <Tooltip title="详情">
            <Button
              type="text"
              size="small"
              shape="circle"
              aria-label="详情"
              icon={<ArrowUpRight />}
              onClick={() => toast.info(`查看「${props.mention.name}」详情`)}
            />
          </Tooltip>
          <Tooltip title="图谱">
            <Button
              type="text"
              size="small"
              shape="circle"
              aria-label="图谱"
              icon={<Share2 />}
              onClick={props.onOpenGraph}
            />
          </Tooltip>
          <Popconfirm
            title="确认移除该概念关联？"
            description="仅移除本文该处关联，不影响概念库词条。"
            okText="移除"
            cancelText="取消"
            getPopupContainer={(trigger) => trigger.parentElement ?? document.body}
            onConfirm={() => props.onRemove(props.mention.id)}
          >
            <Tooltip title="移除">
              <Button type="text" size="small" shape="circle" aria-label="移除" icon={<Minus />} />
            </Tooltip>
          </Popconfirm>
          <Tooltip title="关闭">
            <Button
              type="text"
              size="small"
              shape="circle"
              aria-label="关闭"
              icon={<X />}
              onClick={props.onClose}
            />
          </Tooltip>
        </div>
      </div>
      {editing ? (
        <div className="mt-2 space-y-2">
          <Input.TextArea
            autoSize={{ minRows: 2, maxRows: 4 }}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="flex justify-end gap-1">
            <Tooltip title="取消">
              <Button
                size="small"
                shape="circle"
                aria-label="取消"
                icon={<X />}
                onClick={() => setEditing(false)}
              />
            </Tooltip>
            <Tooltip title="保存">
              <Button
                type="primary"
                size="small"
                shape="circle"
                aria-label="保存"
                icon={<Check />}
                onClick={() => {
                  props.onSaveSummary(props.mention.id, draft.trim() || props.mention.summary);
                  setEditing(false);
                }}
              />
            </Tooltip>
          </div>
        </div>
      ) : (
        <Typography.Paragraph className="mb-0 mt-1.5" style={{ color: token.colorTextSecondary }}>
          {props.mention.summary}
        </Typography.Paragraph>
      )}
      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {props.mention.relations.map((r) => (
          <span
            key={`${r.target}-${r.type}`}
            className="micro rounded px-2 py-0.5"
            style={{
              background: token.colorFillQuaternary,
              border: `1px solid ${token.colorBorderSecondary}`,
              color: token.colorTextSecondary,
            }}
          >
            {r.target} {r.type}
          </span>
        ))}
      </div>
    </div>
  );
}
