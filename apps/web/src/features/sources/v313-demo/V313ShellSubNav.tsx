import { theme } from "antd";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
import {
  type V313DocTreeItem,
  type V313PreviewScene,
  V313_DOC_DIRS,
  V313_DOMAINS,
  V313_EXCLUDED_DIRS,
} from "./v313-demo-data";

const ALL_DOCS: V313DocTreeItem[] = V313_DOC_DIRS.flatMap(
  (dir): readonly V313DocTreeItem[] => dir.docs,
);

const stripMdExt = (title: string): string => title.replace(/\.md$/i, "");

export function buildBreadcrumbs(
  activeScene: V313PreviewScene,
  activeDocId: string,
  selectedDomain: string,
  onSelectScene: (scene: V313PreviewScene) => void,
) {
  if (activeScene === "search") return [{ title: "搜索" }];
  if (activeScene === "sources") return [{ title: "数据源" }, { title: "全部文档" }];
  if (activeScene === "reader") {
    const doc = ALL_DOCS.find((item) => item.id === activeDocId);
    return [
      {
        title: (
          <button
            type="button"
            className="cursor-pointer border-0 bg-transparent p-0"
            onClick={() => onSelectScene("sources")}
          >
            数据源
          </button>
        ),
      },
      ...(doc ? [{ title: doc.dir }, { title: stripMdExt(doc.title) }] : [{ title: "文档阅读" }]),
    ];
  }
  if (activeScene === "glossary") {
    const domain = V313_DOMAINS.find((d) => d.id === selectedDomain);
    return [{ title: "概念库" }, ...(domain ? [{ title: domain.name }] : [])];
  }
  return [{ title: activeScene === "graph" ? "图谱" : "待办" }];
}

function SidebarDocTree({
  activeScene,
  activeDocId,
  onSelectAllDocs,
  onSelectDoc,
}: {
  activeScene: V313PreviewScene;
  activeDocId: string;
  onSelectAllDocs: () => void;
  onSelectDoc: (docId: string) => void;
}) {
  const { token } = theme.useToken();
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(V313_DOC_DIRS.map((dir) => [dir.name, true])),
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-2.5 py-2">
      <button
        type="button"
        onClick={onSelectAllDocs}
        className="flex h-8 w-full shrink-0 cursor-pointer items-center justify-between rounded-md border-0 px-2.5 text-left transition-colors"
        style={{
          background: activeScene === "sources" ? token.colorFillSecondary : "transparent",
          color: activeScene === "sources" ? token.colorText : token.colorTextSecondary,
        }}
      >
        <span className="truncate font-medium">全部文档</span>
        <span className="micro shrink-0 tabular-nums" style={{ color: token.colorTextTertiary }}>
          1284
        </span>
      </button>
      <div className="mt-1.5 min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5">
        {V313_DOC_DIRS.map((dir) => {
          const isOpen = expandedDirs[dir.name] ?? true;
          return (
            <div key={dir.name}>
              <button
                type="button"
                onClick={() => setExpandedDirs((prev) => ({ ...prev, [dir.name]: !isOpen }))}
                className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md border-0 bg-transparent px-1.5 text-left transition-colors"
                style={{ color: token.colorTextSecondary }}
              >
                <span className="micro flex shrink-0 items-center" aria-hidden="true">
                  {isOpen ? <ChevronDown /> : <ChevronRight />}
                </span>
                <span className="micro truncate font-medium">{dir.name}</span>
              </button>
              {isOpen ? (
                <div className="mt-0.5 space-y-0.5 pl-4">
                  {dir.docs.map((doc) => {
                    const isSelected = activeScene === "reader" && activeDocId === doc.id;
                    return (
                      <button
                        key={doc.id}
                        type="button"
                        onClick={() => onSelectDoc(doc.id)}
                        className="flex h-7 w-full cursor-pointer items-center justify-between gap-2 rounded-md border-0 px-2 text-left transition-colors"
                        style={{
                          background: isSelected ? token.colorFillSecondary : "transparent",
                          color: isSelected ? token.colorText : token.colorTextSecondary,
                        }}
                      >
                        <span className="micro truncate">{stripMdExt(doc.title)}</span>
                        {"changed" in doc && doc.changed ? (
                          <span
                            aria-label="文档有更新"
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ background: token.colorWarning }}
                          />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <div
        className="mt-2 flex shrink-0 items-center justify-between px-2.5 pt-2"
        style={{
          borderTop: `1px solid ${token.colorBorderSecondary}`,
          color: token.colorTextTertiary,
        }}
      >
        <span className="micro">已排除目录</span>
        <span className="micro tabular-nums">{V313_EXCLUDED_DIRS.length}</span>
      </div>
    </div>
  );
}

function SidebarDomainList({
  selectedDomain,
  onSelectDomain,
}: { selectedDomain: string; onSelectDomain: (domainId: string) => void }) {
  const { token } = theme.useToken();
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2.5 py-2">
      {V313_DOMAINS.map((domain) => {
        const isSelected = selectedDomain === domain.id;
        return (
          <button
            key={domain.id}
            type="button"
            onClick={() => onSelectDomain(domain.id)}
            className="flex h-8 w-full shrink-0 cursor-pointer items-center justify-between rounded-md border-0 px-2.5 text-left transition-colors"
            style={{
              background: isSelected ? token.colorFillSecondary : "transparent",
              color: isSelected ? token.colorText : token.colorTextSecondary,
            }}
          >
            <span className="truncate font-medium">{domain.name}</span>
            <span
              className="micro shrink-0 tabular-nums"
              style={{ color: token.colorTextTertiary }}
            >
              {domain.count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function V313ShellSubNav({
  activeScene,
  activeDocId,
  selectedDomain,
  onSelectAllDocs,
  onSelectDoc,
  onSelectDomain,
}: {
  activeScene: V313PreviewScene;
  activeDocId: string;
  selectedDomain: string;
  onSelectAllDocs: () => void;
  onSelectDoc: (docId: string) => void;
  onSelectDomain: (domainId: string) => void;
}) {
  const { token } = theme.useToken();
  return (
    <>
      <div
        className="mx-3 my-1.5 shrink-0"
        style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
      />
      {activeScene === "glossary" ? (
        <SidebarDomainList selectedDomain={selectedDomain} onSelectDomain={onSelectDomain} />
      ) : (
        <SidebarDocTree
          activeScene={activeScene}
          activeDocId={activeDocId}
          onSelectAllDocs={onSelectAllDocs}
          onSelectDoc={onSelectDoc}
        />
      )}
    </>
  );
}
