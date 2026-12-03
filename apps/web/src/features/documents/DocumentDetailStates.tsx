import { Button, Card, Spin, theme } from "antd";

export function DocumentDetailLoading() {
  return (
    <div className="flex h-full items-center justify-center">
      <Spin />
    </div>
  );
}

export function DocumentDetailLoadError({ onBackToOverview }: { onBackToOverview: () => void }) {
  const { token } = theme.useToken();

  return (
    <div className="flex h-full items-center justify-center p-6">
      <Card className="w-full max-w-[420px] text-center">
        <div className="space-y-3">
          <p className="t-14" style={{ color: token.colorText }}>
            该文档不存在或已被自动移出文档库。
          </p>
          <Button size="small" onClick={onBackToOverview}>
            返回文档总览
          </Button>
        </div>
      </Card>
    </div>
  );
}
