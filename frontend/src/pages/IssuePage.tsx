import type { Event } from "@devpulse/shared";
import { useState } from "react";
import { useParams } from "react-router";
import { isNotFound } from "../api/client.js";
import { useEvents, useIssue } from "../api/queries.js";
import { ErrorMessage } from "../components/ErrorMessage.js";
import { Page } from "../components/Page.js";
import { Time } from "../components/Time.js";
import { EventDetails } from "../features/issues/EventDetails.js";
import { StatusActions } from "../features/issues/StatusActions.js";
import { EventStatsPanel } from "../features/stats/EventStatsPanel.js";
import { STATUS_LABELS } from "../features/issues/status.js";
import { useLiveUpdates } from "../hooks/useLiveUpdates.js";
import { fullTime } from "../lib/time.js";

/** The key resets the page's state when the address changes to another issue. */
export function IssuePage() {
  const { projectId = "", issueId = "" } = useParams();
  return <IssueContent key={issueId} projectId={projectId} issueId={issueId} />;
}

function IssueContent({ projectId, issueId }: { projectId: string; issueId: string }) {
  const issue = useIssue(issueId);
  const events = useEvents(issueId);
  const [selected, setSelected] = useState<Event>();
  useLiveUpdates(projectId, isNotFound(issue.error));
  const back = { to: `/projects/${projectId}`, label: "Issues" };

  if (issue.isPending) return <p className="loading">Loading issue…</p>;
  if (!issue.data || isNotFound(issue.error)) {
    return (
      <Page title="Issue" back={back}>
        <ErrorMessage error={issue.error} onRetry={() => issue.refetch()} />
      </Page>
    );
  }

  const items = events.data?.pages.flatMap((page) => page.items) ?? [];
  // Kept as a whole, so newer events cannot replace the one being read even when they push it off the list.
  if (selected === undefined && items[0]) setSelected(items[0]);
  return (
    <Page title={issue.data.title} back={back} actions={<StatusActions issue={issue.data} />}>
      <dl className="summary">
        <div>
          <dt>Status</dt>
          <dd>{STATUS_LABELS[issue.data.status]}</dd>
        </div>
        <div>
          <dt>Events</dt>
          <dd>{issue.data.count.toLocaleString("en")}</dd>
        </div>
        <div>
          <dt>First seen</dt>
          <dd>
            <Time value={issue.data.firstSeen} />
          </dd>
        </div>
        <div>
          <dt>Last seen</dt>
          <dd>
            <Time value={issue.data.lastSeen} />
          </dd>
        </div>
      </dl>
      <EventStatsPanel source="issues" id={issueId} />
      {events.isPending && <p className="loading">Loading occurrences…</p>}
      {events.isError && <ErrorMessage error={events.error} onRetry={() => events.refetch()} />}
      {events.isSuccess && items.length === 0 && !selected && (
        <p className="empty">The occurrences of this issue were deleted because of their age.</p>
      )}
      {selected && <EventDetails event={selected} projectId={projectId} />}
      {items.length > 0 && (
        <section aria-labelledby="occurrences">
          <h2 id="occurrences">Occurrences</h2>
          <ul className="occurrences">
            {items.map((event) => (
              <li key={event.id}>
                <button type="button" aria-pressed={event.id === selected?.id} onClick={() => setSelected(event)}>
                  <span>{fullTime(event.timestamp)}</span>
                  <span className="occurrence-message">{event.message}</span>
                </button>
              </li>
            ))}
          </ul>
          {events.hasNextPage && (
            <button type="button" onClick={() => events.fetchNextPage()} disabled={events.isFetchingNextPage}>
              Load more
            </button>
          )}
        </section>
      )}
    </Page>
  );
}
