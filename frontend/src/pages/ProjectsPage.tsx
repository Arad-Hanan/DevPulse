import { Link } from "react-router";
import { useProjects } from "../api/queries.js";
import { ErrorMessage } from "../components/ErrorMessage.js";
import { Page } from "../components/Page.js";
import { CreateProject } from "../features/projects/CreateProject.js";
import { LimitNotice } from "../features/usage/LimitNotice.js";

export function ProjectsPage() {
  const projects = useProjects();
  return (
    <Page title="Projects">
      <LimitNotice />
      {projects.isPending && <p className="loading">Loading projects…</p>}
      {projects.isError && <ErrorMessage error={projects.error} onRetry={() => projects.refetch()} />}
      {projects.data?.length === 0 && <p>Create a project for each app you want to monitor.</p>}
      {projects.data && projects.data.length > 0 && (
        <ul className="projects">
          {projects.data.map((project) => (
            <li key={project.id}>
              <Link to={`/projects/${project.id}`}>{project.name}</Link>
            </li>
          ))}
        </ul>
      )}
      {projects.data && <CreateProject />}
    </Page>
  );
}
