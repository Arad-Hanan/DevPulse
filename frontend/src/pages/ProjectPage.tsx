import { useCallback, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { isNotFound } from "../api/client.js";
import { useHasIssues, useIssues, useProject } from "../api/queries.js";
import { ErrorMessage } from "../components/ErrorMessage.js";
import { LiveStatus } from "../components/LiveStatus.js";
import { Page } from "../components/Page.js";
import { EnvironmentSelect } from "../features/issues/EnvironmentSelect.js";
import { IssueList } from "../features/issues/IssueList.js";
import { IssueSearch } from "../features/issues/IssueSearch.js";
import { parseFilter, StatusFilter } from "../features/issues/StatusFilter.js";
import { STATUS_LABELS } from "../features/issues/status.js";
import { ConnectApp } from "../features/projects/ConnectApp.js";
import { EventStatsPanel } from "../features/stats/EventStatsPanel.js";
import { LimitNotice } from "../features/usage/LimitNotice.js";
import { useLiveUpdates } from "../hooks/useLiveUpdates.js";

const BACK = { to: "/projects", label: "Projects" };

/** The server refuses longer names, and none are stored. */
const MAX_ENVIRONMENT = 100;

/** The key resets the page's state when the address changes to another project. */
export function ProjectPage() {
  const { projectId = "" } = useParams();
  return <ProjectContent key={projectId} projectId={projectId} />;
}

function ProjectContent({ projectId }: { projectId: string }) {
  const [params, setParams] = useSearchParams();
  const filter = parseFilter(params.get("status"));
  const search = params.get("search") ?? "";
  const environment = (params.get("environment") ?? "").slice(0, MAX_ENVIRONMENT);
  const setParam = useCallback(
    (name: string, value: string, options?: { replace: boolean }) =>
      setParams((previous) => {
        const next = new URLSearchParams(previous);
        if (value) next.set(name, value);
        else next.delete(name);
        return next;
      }, options),
    [setParams],
  );
  const setSearch = useCallback((value: string) => setParam("search", value, { replace: true }), [setParam]);
  const setEnvironment = (value: string) => setParam("environment", value);
  const project = useProject(projectId);
  const connected = useLiveUpdates(projectId, isNotFound(project.error));
  const issues = useIssues(projectId, filter === "ALL" ? undefined : filter, search, environment);

  const anyIssue = useHasIssues(projectId);
  const items = issues.data?.pages.flatMap((page) => page.items) ?? [];
  // Remembered, so that the chart stays when a filter or a search then finds nothing.
  const [hasIssues, setHasIssues] = useState(false);
  if (!hasIssues && (anyIssue.data || items.length > 0)) setHasIssues(true);

  if (project.isPending || anyIssue.isPending) return <p className="loading">Loading project…</p>;
  // A failed reload in the background is no reason to hide the page.
  if (!project.data || isNotFound(project.error)) {
    return (
      <Page title="Project" back={BACK}>
        <ErrorMessage error={project.error} onRetry={() => project.refetch()} />
      </Page>
    );
  }

  return (
    <Page
      title={project.data.name}
      back={BACK}
      actions={
        <div className="project-actions">
          <LiveStatus connected={connected} />
          <Link to={`/projects/${projectId}/settings`}>Settings</Link>
        </div>
      }
    >
      <LimitNotice />
      <ConnectApp project={project.data} defaultOpen={anyIssue.data === false} />
      {hasIssues && <EventStatsPanel source="projects" id={projectId} />}
      <div className="list-controls">
        <StatusFilter current={filter} />
        <div className="issue-filters">
          <EnvironmentSelect projectId={projectId} value={environment} onChange={setEnvironment} />
          <IssueSearch value={search} onChange={setSearch} />
        </div>
      </div>
      {environment && hasIssues && <p className="hint">The chart and the event counts include all environments.</p>}
      {issues.isPending && <p className="loading">Loading issues…</p>}
      {issues.isError && <ErrorMessage error={issues.error} onRetry={() => issues.refetch()} />}
      {issues.isSuccess && items.length === 0 && (
        <p className="empty">
          {filter === "ALL" && !search && !environment
            ? "No errors received yet. Follow the steps under “Connect an app” to start sending them."
            : [
                "No",
                filter !== "ALL" && STATUS_LABELS[filter].toLowerCase(),
                "issues",
                search && `match “${search}”`,
                environment && `in “${environment}”`,
              ]
                .filter(Boolean)
                .join(" ") + "."}
          {environment && (
            <>
              {" "}
              <button type="button" onClick={() => setEnvironment("")}>
                Show all environments
              </button>
            </>
          )}
        </p>
      )}
      {items.length > 0 && <IssueList issues={items} showStatus={filter === "ALL"} />}
      {issues.hasNextPage && (
        <button type="button" onClick={() => issues.fetchNextPage()} disabled={issues.isFetchingNextPage}>
          Load more
        </button>
      )}
    </Page>
  );
}
