import { Card, Input, Segmented, Switch, Tooltip, Typography, theme } from "antd";
import { Search } from "lucide-react";
import { useState } from "react";
import { DEMO_CONCEPTS, type DemoFreshness } from "./v311-demo-data";

function FreshnessDot({ freshness }: { readonly freshness: DemoFreshness }) {
  const { token } = theme.useToken();
  if (freshness === "fresh") return null;
  const isDeleted = freshness === "deleted";
  const color = isDeleted ? token.colorError : token.colorWarning;
  const label = isDeleted ? "来源已删除" : "来源已变更";
  return (
    <Tooltip title={label}>
      <span
        aria-label={label}
        style={{
          display: "inline-block",
          width: 6,
          height: 6,
          borderRadius: "50%",
          backgroundColor: color,
          flexShrink: 0,
        }}
      />
    </Tooltip>
  );
}

export function V311ConceptListScene() {
  const { token } = theme.useToken();
  const [onlyOutdated, setOnlyOutdated] = useState(false);
  const [viewMode, setViewMode] = useState<"列表" | "分组">("列表");

  const visibleItems = onlyOutdated
    ? DEMO_CONCEPTS.filter((item) => item.freshness !== "fresh")
    : DEMO_CONCEPTS;
  const outdatedCount = DEMO_CONCEPTS.filter((item) => item.freshness !== "fresh").length;

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside
        className="flex w-52 shrink-0 flex-col gap-1 p-3"
        style={{
          backgroundColor: token.colorBgLayout,
          borderRight: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Typography.Text type="secondary" className="micro px-2 py-1">
          知识域
        </Typography.Text>
        {[
          { name: "全部概念", count: 4, active: true },
          { name: "系统架构", count: 2, active: false },
          { name: "安全与访问", count: 1, active: false },
          { name: "归档参考", count: 1, active: false },
        ].map((domain) => (
          <div
            key={domain.name}
            className="flex items-center justify-between rounded-md px-2.5 py-1.5"
            style={{
              backgroundColor: domain.active ? token.colorFillSecondary : "transparent",
              color: domain.active ? token.colorPrimary : token.colorText,
            }}
          >
            <Typography.Text style={{ color: "inherit" }}>{domain.name}</Typography.Text>
            <Typography.Text type="secondary" className="micro">
              {domain.count}
            </Typography.Text>
          </div>
        ))}
      </aside>

      <main
        className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-5"
        style={{ backgroundColor: token.colorBgContainer }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Input
              prefix={<Search />}
              placeholder="筛选概念名称或别名"
              style={{ width: 220 }}
              allowClear
            />
            <Segmented
              value={viewMode}
              options={["列表", "分组"]}
              onChange={(val) => setViewMode(val as "列表" | "分组")}
            />
          </div>

          <div className="flex items-center gap-2">
            <Typography.Text type="secondary">仅看待更新</Typography.Text>
            <Tooltip title="待更新概念数">
              <Typography.Text type="secondary" className="micro">
                {outdatedCount}
              </Typography.Text>
            </Tooltip>
            <Switch
              size="small"
              checked={onlyOutdated}
              onChange={setOnlyOutdated}
              aria-label="仅看待更新"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          <div className="flex flex-col gap-2.5 lg:col-span-2">
            {visibleItems.map((item) => (
              <div
                key={item.id}
                className="flex items-start justify-between gap-3 rounded-lg px-3.5 py-3"
                style={{
                  border: `1px solid ${token.colorBorderSecondary}`,
                  backgroundColor: token.colorBgContainer,
                }}
              >
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <FreshnessDot freshness={item.freshness} />
                    <Typography.Text strong>{item.name}</Typography.Text>
                    <Typography.Text type="secondary" className="micro">
                      {item.typeLabel}
                    </Typography.Text>
                  </div>
                  <Typography.Text type="secondary" ellipsis>
                    {item.summary}
                  </Typography.Text>
                  <Typography.Text type="secondary" className="micro">
                    {item.sourcePath}
                  </Typography.Text>
                </div>
                <Tooltip title="关联来源数">
                  <Typography.Text type="secondary" className="micro shrink-0">
                    {item.evidenceCount}
                  </Typography.Text>
                </Tooltip>
              </div>
            ))}
          </div>

          <Card
            size="small"
            title="快速预览"
            style={{
              alignSelf: "start",
              borderColor: token.colorBorderSecondary,
            }}
          >
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <FreshnessDot freshness="changed" />
                <Typography.Text strong>串行写队列</Typography.Text>
                <Typography.Text type="secondary" className="micro">
                  来源已变更
                </Typography.Text>
              </div>
              <Typography.Text type="secondary">
                所有正式知识落盘经单一串行队列原子执行，防止并发覆盖。
              </Typography.Text>
              <Typography.Text type="secondary" className="micro">
                架构/存储与并发约定.md · L42
              </Typography.Text>
            </div>
          </Card>
        </div>
      </main>
    </div>
  );
}
