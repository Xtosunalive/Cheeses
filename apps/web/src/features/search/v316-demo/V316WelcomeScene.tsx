import { Alert, Button, Card, Input, Typography, theme } from "antd";
import { BookOpen, FolderOpen, Moon, Sun } from "lucide-react";
import { useState } from "react";

export interface V316WelcomeSceneProps {
  isDark: boolean;
  onToggleTheme: () => void;
  onOpenMyDirectory: (dirPath: string) => void;
  onTryDemoLibrary: () => void;
}

export function V316WelcomeScene({
  isDark,
  onToggleTheme,
  onOpenMyDirectory,
  onTryDemoLibrary,
}: V316WelcomeSceneProps) {
  const { token } = theme.useToken();
  const [dirPath, setDirPath] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleOpen = () => {
    const trimmed = dirPath.trim();
    if (!trimmed) {
      setErrorMsg("请输入本地 Markdown 笔记目录路径。");
      return;
    }
    setErrorMsg(null);
    onOpenMyDirectory(trimmed);
  };

  return (
    <div
      className="relative flex min-h-screen w-screen flex-col items-center justify-center p-6"
      style={{ background: token.colorBgLayout }}
      data-testid="v316-welcome-scene"
    >
      <div className="absolute top-4 right-4">
        <Button
          type="text"
          icon={isDark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
          style={{ color: token.colorTextSecondary }}
          aria-label={isDark ? "切换浅色主题" : "切换深色主题"}
          onClick={onToggleTheme}
        />
      </div>

      <div className="w-full max-w-[540px] space-y-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <img
            src={isDark ? "/brand-logo.png" : "/brand-logo-dark.png"}
            alt="Cheeses"
            className="size-10 object-contain"
            draggable={false}
          />
          <Typography.Title level={3} className="m-0!">
            Cheeses
          </Typography.Title>
          <Typography.Text type="secondary">
            搜索本地 Markdown 笔记并定位原文行号，也可开放给 AI 助手只读引用。
          </Typography.Text>
        </div>

        <Card
          styles={{ body: { padding: 24 } }}
          style={{
            background: token.colorBgContainer,
            borderColor: token.colorBorderSecondary,
          }}
        >
          <div className="space-y-4">
            <div className="space-y-2">
              <Typography.Text strong>本地笔记目录</Typography.Text>
              <Input
                size="large"
                allowClear
                value={dirPath}
                onChange={(e) => {
                  setDirPath(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                onPressEnter={handleOpen}
                placeholder="输入本地 Markdown 文件夹路径，例如 ~/Notes"
                aria-label="本地笔记目录路径"
                data-testid="welcome-dir-input"
              />
              <Typography.Text type="secondary" className="micro block">
                仅读取现有文件夹，不会复制或改动你的原始 Markdown 文件。
              </Typography.Text>
            </div>

            {errorMsg ? <Alert type="error" showIcon title={errorMsg} /> : null}

            <div className="flex flex-col gap-2.5 pt-1">
              <Button
                type="primary"
                size="large"
                block
                icon={<FolderOpen aria-hidden="true" />}
                onClick={handleOpen}
                data-testid="btn-welcome-open-dir"
              >
                打开此目录
              </Button>
              <Button
                size="large"
                block
                icon={<BookOpen aria-hidden="true" />}
                onClick={onTryDemoLibrary}
                data-testid="btn-welcome-try-demo"
              >
                先用示例笔记体验
              </Button>
            </div>
          </div>
        </Card>

        <div className="grid grid-cols-2 gap-3">
          <div
            className="rounded-lg px-4 py-3"
            style={{
              background: token.colorBgContainer,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <Typography.Text strong className="block">
              无需整理，直接搜索
            </Typography.Text>
            <Typography.Text type="secondary" className="micro mt-1 block">
              不改目录结构，即刻定位正文与行号，并可按文件夹授权给 AI 助手读取。
            </Typography.Text>
          </div>
          <div
            className="rounded-lg px-4 py-3"
            style={{
              background: token.colorBgContainer,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <Typography.Text strong className="block">
              按需保存概念卡片
            </Typography.Text>
            <Typography.Text type="secondary" className="micro mt-1 block">
              看到关键结论可存为概念卡片，原笔记修改后自动提醒核对更新。
            </Typography.Text>
          </div>
        </div>
      </div>
    </div>
  );
}
