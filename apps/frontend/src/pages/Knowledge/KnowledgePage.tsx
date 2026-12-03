import WorkspacePageHeader from '../../components/Layout/WorkspacePageHeader';
import React from 'react';
import KnowledgeImports from '../../components/FileUpload/KnowledgeImports';
import { useServices } from '../../hooks/useServices';
import { useTheme } from '../../hooks/useTheme';
import './KnowledgePage.css';

const KnowledgePage: React.FC = () => {
  const { embeddingService } = useServices();
  const { theme } = useTheme();

  return (
    <main className={`knowledge-page workspace-page-scroll ${theme}`} data-bs-theme={theme} aria-labelledby="knowledge-title">
      <div className="workspace-page-body knowledge-page__content">
        <WorkspacePageHeader title="Knowledge" id="knowledge-title" />

        <KnowledgeImports embeddingService={embeddingService} />
      </div>
    </main>
  );
};

export default KnowledgePage;
