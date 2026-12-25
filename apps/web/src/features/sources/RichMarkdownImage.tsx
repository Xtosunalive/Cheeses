import { Button, Typography, theme } from "antd";
import { Image as ImageIcon, ImageOff, ShieldAlert } from "lucide-react";
import { useState } from "react";

export interface RichMarkdownImageProps {
  readonly url: string;
  readonly safeUrl: string | null;
  readonly alt: string;
  readonly title: string | null;
}

function isRemoteHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

function extractHost(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/**
 * 只读富渲染安全图片节点（W2 复核裁决方案 1）：
 * - 危险协议：展示删除线防 XSS 拦截提示；
 * - 本地相对路径：展示只读本地附件占位，不向应用源站发无效 GET 产生破图；
 * - 远程 http(s) 图片：默认不自动外发请求，点击「加载图片」后带 `referrerPolicy="no-referrer"` 加载。
 */
export function RichMarkdownImage({ url, safeUrl, alt, title }: RichMarkdownImageProps) {
  const { token } = theme.useToken();
  const [loaded, setLoaded] = useState(false);

  if (safeUrl === null) {
    return (
      <Typography.Text
        type="secondary"
        delete
        title={`已拦截不安全图片：${url}`}
        className="inline-flex items-center gap-1"
      >
        <ShieldAlert />
        {alt || url}
      </Typography.Text>
    );
  }

  if (!isRemoteHttpUrl(safeUrl)) {
    return (
      <span
        data-testid="rich-image-local-placeholder"
        title={`本地图片附件：${safeUrl}`}
        className="micro inline-flex items-center gap-1.5 rounded-[6px] px-2 py-1 align-middle"
        style={{
          backgroundColor: token.colorFillQuaternary,
          border: `1px solid ${token.colorBorderSecondary}`,
          color: token.colorTextSecondary,
        }}
      >
        <ImageOff />
        <span>本地图片：{alt || safeUrl}</span>
      </span>
    );
  }

  if (loaded) {
    return (
      <img
        src={safeUrl}
        alt={alt}
        title={title ?? undefined}
        referrerPolicy="no-referrer"
        loading="lazy"
        className="max-w-full rounded-[6px]"
      />
    );
  }

  const host = extractHost(safeUrl);
  return (
    <span
      data-testid="rich-image-remote-placeholder"
      title={`远程图片（默认不自动加载）：${safeUrl}`}
      className="micro inline-flex flex-wrap items-center gap-1.5 rounded-[6px] px-2 py-1 align-middle"
      style={{
        backgroundColor: token.colorFillQuaternary,
        border: `1px solid ${token.colorBorderSecondary}`,
        color: token.colorTextSecondary,
      }}
    >
      <ImageIcon />
      <span>{alt ? `${alt}（${host}）` : `远程图片（${host}）`}</span>
      <Button
        type="link"
        size="small"
        onClick={() => setLoaded(true)}
        data-testid="rich-image-load-btn"
        style={{ padding: 0, height: "auto" }}
      >
        加载图片
      </Button>
    </span>
  );
}
