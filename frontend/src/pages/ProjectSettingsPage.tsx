import { useParams } from "react-router";
import { useProject } from "../api/queries.js";
import { ErrorMessage } from "../components/ErrorMessage.js";
import { Page } from "../components/Page.js";
import { AlertSettings } from "../features/alerts/AlertSettings.js";
import { ProjectSettings } from "../features/projects/ProjectSettings.js";

export function ProjectSettingsPage() {
  const { projectId = "" } = useParams();
  const project = useProject(projectId);

  if (project.isPending) return <p className="loading">Loading settings…</p>;
  const back = { to: `/projects/${projectId}`, label: project.data?.name ?? "Project" };
  return (
    <Page title="Settings" back={back}>
      {/* A failed reload in the background must not throw away what is being typed. */}
      {project.data ? (
        <>
          <AlertSettings projectId={projectId} />
          <ProjectSettings key={projectId} project={project.data} />
        </>
      ) : (
        <ErrorMessage error={project.error} onRetry={() => project.refetch()} />
      )}
    </Page>
  );
}
