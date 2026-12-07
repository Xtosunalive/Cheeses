import type { AppRoute } from "./router";

export function buildRouteBreadcrumbs(input: {
  route: AppRoute;
  activeConceptTitle: string;
  activeDocumentPath: string;
  activeZoneName?: string;
  settingsPanelLabel: string;
  navigate: (next: AppRoute) => void;
}): Array<{ label: string; onClick?: () => void }> {
  const {
    route,
    activeConceptTitle,
    activeDocumentPath,
    activeZoneName,
    settingsPanelLabel,
    navigate,
  } = input;
  switch (route.view) {
    case "concepts":
      return [{ label: "概念库" }];
    case "concept-detail":
      return [
        { label: "概念库", onClick: () => navigate({ view: "concepts" }) },
        { label: activeConceptTitle || "概念详情" },
      ];
    case "concept-pending":
      return [
        { label: "概念库", onClick: () => navigate({ view: "concepts" }) },
        { label: activeConceptTitle || route.pendingKey },
      ];
    case "documents":
      return [{ label: "文档库" }];
    case "document-detail": {
      const segments = activeDocumentPath ? activeDocumentPath.split("/").filter(Boolean) : [];
      const dirSegments = segments.length > 1 ? segments.slice(0, -1) : [];
      if (dirSegments.length === 0) {
        return [{ label: "文档库", onClick: () => navigate({ view: "documents" }) }];
      }
      return [
        { label: "文档库", onClick: () => navigate({ view: "documents" }) },
        ...dirSegments.map((seg) => ({ label: seg })),
      ];
    }
    case "graph":
      return [{ label: "图谱" }];
    case "settings":
      if (route.panel === "zones" && route.zoneId) {
        return [
          { label: "设置", onClick: () => navigate({ view: "settings", panel: "models" }) },
          {
            label: settingsPanelLabel,
            onClick: () => navigate({ view: "settings", panel: "zones" }),
          },
          { label: activeZoneName || "知识域详情" },
        ];
      }
      return [
        { label: "设置", onClick: () => navigate({ view: "settings", panel: route.panel }) },
        { label: settingsPanelLabel },
      ];
  }
}
