import { Button, Typography, theme } from "antd";
import { FolderOpen } from "lucide-react";

export interface DemoLibraryBannerProps {
  readonly onSwitchToMyDir: () => void;
}

/** 浏览内置示例笔记时在工作区顶部展示的轻提示横幅，引导用户一键切回自有本地目录。 */
export function DemoLibraryBanner({ onSwitchToMyDir }: DemoLibraryBannerProps) {
  const { token } = theme.useToken();

  return (
    <div
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-1.5"
      style={{
        background: token.colorBgLayout,
        borderBottom: `1px solid ${token.colorBorderSecondary}`,
      }}
      data-testid="demo-library-banner"
    >
      <Typography.Text style={{ color: token.colorTextSecondary }} className="micro">
        当前正在浏览示例笔记
      </Typography.Text>
      <Button
        size="small"
        type="text"
        icon={<FolderOpen aria-hidden="true" />}
        onClick={onSwitchToMyDir}
        data-testid="btn-switch-from-demo"
      >
        切换为我的目录
      </Button>
    </div>
  );
}
