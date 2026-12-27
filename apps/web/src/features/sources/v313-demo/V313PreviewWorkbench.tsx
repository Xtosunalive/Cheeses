import { useEffect, useState } from "react";
import { V313GlossaryScene } from "./V313GlossaryScene";
import { V313GraphScene } from "./V313GraphScene";
import { V313MergedShell } from "./V313MergedShell";
import { V313ProposalsScene } from "./V313ProposalsScene";
import { V313ReaderScene } from "./V313ReaderScene";
import { V313SearchScene } from "./V313SearchScene";
import { V313SourcesScene } from "./V313SourcesScene";
import { type V313PreviewScene, V313_DOC_DIRS, V313_DOMAINS } from "./v313-demo-data";

export interface V313PreviewWorkbenchProps {
  initialScene: V313PreviewScene;
  isDark: boolean;
  onToggleDark: () => void;
}

export function V313PreviewWorkbench({
  initialScene,
  isDark,
  onToggleDark,
}: V313PreviewWorkbenchProps) {
  const [activeScene, setActiveScene] = useState<V313PreviewScene>(initialScene);
  const [activeDocId, setActiveDocId] = useState<string>(V313_DOC_DIRS[0].docs[0].id);
  const [selectedDomain, setSelectedDomain] = useState<string>(V313_DOMAINS[0].id);

  useEffect(() => {
    setActiveScene(initialScene);
  }, [initialScene]);

  const handleOpenDoc = (docId: string) => {
    setActiveDocId(docId);
    setActiveScene("reader");
  };

  const renderScene = () => {
    switch (activeScene) {
      case "reader":
        return (
          <V313ReaderScene
            activeDocId={activeDocId}
            onBackToSources={() => setActiveScene("sources")}
            onOpenGraph={() => setActiveScene("graph")}
          />
        );
      case "sources":
        return <V313SourcesScene onOpenDoc={handleOpenDoc} />;
      case "search":
        return <V313SearchScene onOpenDoc={handleOpenDoc} />;
      case "glossary":
        return <V313GlossaryScene selectedDomain={selectedDomain} />;
      case "graph":
        return <V313GraphScene isDark={isDark} />;
      case "proposals":
        return <V313ProposalsScene />;
    }
  };

  return (
    <V313MergedShell
      activeScene={activeScene}
      onSelectScene={setActiveScene}
      activeDocId={activeDocId}
      onSelectDoc={handleOpenDoc}
      selectedDomain={selectedDomain}
      onSelectDomain={setSelectedDomain}
      isDark={isDark}
      onToggleDark={onToggleDark}
    >
      {renderScene()}
    </V313MergedShell>
  );
}
