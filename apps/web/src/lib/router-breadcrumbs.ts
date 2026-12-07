import type { AppRoute } from "./router";

export function buildRouteBreadcrumbs(input: {
  route: AppRoute;
  activeConceptTitle: string;
  activeDocumentPath: string;
  activeDomainName?: string;
  settingsPanelLabel: string;
  navigate: (next: AppRoute) => void;
}): Array<{ label: string; onClick?: () => void }> {
  const {
    route,
    activeConceptTitle,
    activeDocumentPath,
    activeDomainName,
    settingsPanelLabel,
    navigate,
  } = input;
  switch (route.view) {
    case "glossary":
      if (route.domain && activeDomainName) {
        return [
          { label: "概念库", onClick: () => navigate({ view: "glossary" }) },
          { label: activeDomainName },
        ];
      }
      if (route.pending) {
        return [
          { label: "概念库", onClick: () => navigate({ view: "glossary" }) },
          { label: "待我处理" },
        ];
      }
      if (route.unassigned) {
        return [
          { label: "概念库", onClick: () => navigate({ view: "glossary" }) },
          { label: "未归域" },
        ];
      }
      return [{ label: "概念库" }];
    case "concept-detail":
      return [
        { label: "概念库", onClick: () => navigate({ view: "glossary" }) },
        { label: activeConceptTitle || "概念详情" },
      ];
    case "concept-pending":
      return [
        { label: "概念库", onClick: () => navigate({ view: "glossary" }) },
        { label: activeConceptTitle || route.pendingKey },
      ];
    case "sources":
      return [{ label: "数据源" }];
    case "source-detail": {
      const segments = activeDocumentPath ? activeDocumentPath.split("/").filter(Boolean) : [];
      const dirSegments = segments.length > 1 ? segments.slice(0, -1) : [];
      if (dirSegments.length === 0) {
        return [{ label: "数据源", onClick: () => navigate({ view: "sources" }) }];
      }
      return [
        { label: "数据源", onClick: () => navigate({ view: "sources" }) },
        ...dirSegments.map((seg) => ({ label: seg })),
      ];
    }
    case "graph":
      return [{ label: "图谱" }];
    case "settings":
      return [
        { label: "设置", onClick: () => navigate({ view: "settings", panel: route.panel }) },
        { label: settingsPanelLabel },
      ];
    case "governance":
      return [{ label: "治理待办" }];
  }
}
