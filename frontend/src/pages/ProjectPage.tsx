import { useCallback } from "react";
import { useParams, useSearchParams } from "react-router";
import { useHasIssues, useIssues, useProject } from "../api/queries.js";
import { ErrorMessage } from "../components/ErrorMessage.js";
import { LiveStatus } from "../components/LiveStatus.js";
import { Page } from "../components/Page.js";
import { IssueList } from "../features/issues/IssueList.js";
import { IssueSearch } from "../features/issues/IssueSearch.js";
import { parseFilter, StatusFilter } from "../features/issues/StatusFilter.js";
import { STATUS_LABELS } from "../features/issues/status.js";
import { ConnectApp } from "../features/projects/ConnectApp.js";
import { EventStatsPanel } from "../features/stats/EventStatsPanel.js";
import { useLiveUpdates } from "../hooks/useLiveUpdates.js";

const BACK = { to: "/projects", label: "Projects" };

export function ProjectPage() {
  const { projectId = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const filter = parseFilter(params.get("status"));
  const search = params.get("search") ?? "";
  const setSearch = useCallback(
    (value: string) =>
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          if (value) next.set("search", value);
          else next.delete("search");
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  const project = useProject(projectId);
  const connected = useLiveUpdates(projectId);
  const issues = useIssues(projectId, filter === "ALL" ? undefined : filter, search);

  const anyIssue = useHasIssues(projectId);

  if (project.isPending || anyIssue.isPending) return <p className="loading">Loading project…</p>;
  if (project.isError) {
    return (
      <Page title="Project" back={BACK}>
        <ErrorMessage error={project.error} onRetry={() => project.refetch()} />
      </Page>
    );
  }

  const items = issues.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Page
      title={project.data.name}
      back={BACK}
      actions={<LiveStatus connected={connected} />}
    >
      <ConnectApp project={project.data} defaultOpen={anyIssue.data === false} />
      {(anyIssue.data || items.length > 0) && <EventStatsPanel source="projects" id={projectId} />}
      <div className="list-controls">
        <StatusFilter current={filter} />
        <IssueSearch value={search} onChange={setSearch} />
      </div>
      {issues.isPending && <p className="loading">Loading issues…</p>}
      {issues.isError && <ErrorMessage error={issues.error} onRetry={() => issues.refetch()} />}
      {issues.isSuccess && items.length === 0 && (
        <p className="empty">
          {search
            ? `No ${filter === "ALL" ? "" : `${STATUS_LABELS[filter].toLowerCase()} `}issues match “${search}”.`
            : filter === "ALL"
            ? "No errors received yet. Follow the steps under “Connect an app” to start sending them."
            : `No ${STATUS_LABELS[filter].toLowerCase()} issues.`}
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
