import { Card, Descriptions, Space, Table, Tag, Typography, theme } from "antd";

const { Title, Text } = Typography;

const DEMO_CONCEPTS = [
  {
    key: "c1",
    name: "打印队列重发",
    type: "排障现象",
    domain: "运维排障",
    relations: 2,
    evidence: 3,
    updatedAt: "2026-12-18",
  },
  {
    key: "c2",
    name: "暖光夜景白平衡",
    type: "拍摄参数",
    domain: "摄影笔记",
    relations: 1,
    evidence: 2,
    updatedAt: "2026-12-10",
  },
];

export function V38CleanupScene() {
  const { token } = theme.useToken();

  return (
    <div
      className="flex flex-1 flex-col gap-4 overflow-y-auto p-4"
      style={{ backgroundColor: token.colorBgContainer }}
    >
      <Card size="small" title="数据源（W1 清旧后）">
        <Descriptions size="small" column={2}>
          <Descriptions.Item label="已移除旧入口">
            批量「AI 发现」按钮、单篇「AI 发现」与失败重试状态
          </Descriptions.Item>
          <Descriptions.Item label="保留核心能力">
            作者隔离、文档属性折叠、正反向自然引用、问题文件（对齐目录开放）
          </Descriptions.Item>
        </Descriptions>
      </Card>

      <Card
        size="small"
        title="概念库（极简手工版，已移除「治理 ▾」3 抽屉与「AI 起草 Wiki 综述」）"
        extra={
          <Space size="small">
            <Tag bordered>概念类型</Tag>
            <Tag bordered>别名词典</Tag>
          </Space>
        }
      >
        <Table
          size="small"
          pagination={false}
          dataSource={DEMO_CONCEPTS}
          columns={[
            { title: "概念名称", dataIndex: "name", key: "name" },
            { title: "类型", dataIndex: "type", key: "type" },
            { title: "知识域", dataIndex: "domain", key: "domain" },
            { title: "关系", dataIndex: "relations", key: "relations" },
            { title: "证据", dataIndex: "evidence", key: "evidence" },
            { title: "更新时间", dataIndex: "updatedAt", key: "updatedAt" },
          ]}
        />
        <div className="mt-3">
          <Text type="secondary">
            默认落地页已切至「搜索」；手工概念库、双链发现、图谱与旧 7 个 MCP 概念工具完整保留。
          </Text>
        </div>
      </Card>
    </div>
  );
}
