import { Button } from "@/components/ui/Button";
import { buildObsidianOpenUrl, copyTextToClipboard } from "@/lib/obsidian";
import { Check, Copy, ExternalLink } from "lucide-react";
import { type ReactNode, useState } from "react";

export interface SidePanelProps {
  title: string;
  children: ReactNode;
}

export function SidePanel({ title, children }: SidePanelProps) {
  return (
    <aside
      className="w-[248px] shrink-0 border-l-hairline bg-[var(--surface-panel)] overflow-y-auto"
      data-testid="side-panel"
    >
      <div className="px-4 py-3 border-b-hairline">
        <h2 className="t-12 font-semibold text-[var(--text-secondary)]">{title}</h2>
      </div>
      <div className="divide-y-[0.5px] divide-[var(--border-hairline)]">{children}</div>
    </aside>
  );
}

export function SidePanelSection({
  title,
  children,
}: {
  title?: string;
  children: ReactNode;
}) {
  return (
    <section className="px-4 py-3.5 space-y-2.5">
      {title ? <h3 className="t-12 font-medium text-[var(--text-muted)]">{title}</h3> : null}
      {children}
    </section>
  );
}

export function ObsidianFileActions({
  libraryName,
  relativePath,
}: {
  libraryName: string;
  relativePath: string;
}) {
  const [copied, setCopied] = useState(false);
  const obsidianUrl = buildObsidianOpenUrl(libraryName, relativePath);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(relativePath);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div className="space-y-2">
      <div
        className="rounded-[6px] border-hairline bg-[var(--surface-elevated)] px-2.5 py-1.5 t-12 text-[var(--text-secondary)] break-all font-mono"
        data-testid="side-panel-relative-path"
      >
        {relativePath}
      </div>
      <div className="flex flex-col gap-1.5">
        <a
          href={obsidianUrl}
          className="inline-flex h-7 items-center justify-center gap-1.5 rounded-[6px] border-hairline bg-[var(--surface-elevated)] px-2.5 t-12 font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] transition-colors duration-150 ease-out"
          data-testid="btn-open-obsidian"
        >
          <ExternalLink className="h-3.5 w-3.5" />
          <span>在 Obsidian 打开</span>
        </a>
        <Button
          variant="ghost"
          size="sm"
          onClick={handleCopy}
          className="w-full justify-center"
          data-testid="btn-copy-relative-path"
        >
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          <span>{copied ? "已复制路径" : "复制相对路径"}</span>
        </Button>
      </div>
    </div>
  );
}
