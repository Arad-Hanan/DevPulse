import { issueStatusSchema, type Issue, type IssueStatus } from "@devpulse/shared";
import { useUpdateIssueStatus } from "../../api/queries.js";
import { ErrorMessage } from "../../components/ErrorMessage.js";

const ACTIONS: Record<IssueStatus, string> = { UNRESOLVED: "Reopen", RESOLVED: "Resolve", IGNORED: "Ignore" };

export function StatusActions({ issue }: { issue: Issue }) {
  const update = useUpdateIssueStatus(issue.id);
  return (
    <div className="button-row">
      {issueStatusSchema.options
        .filter((status) => status !== issue.status)
        .map((status) => (
          <button
            key={status}
            type="button"
            className={status === "RESOLVED" ? "primary" : undefined}
            disabled={update.isPending}
            onClick={() => update.mutate(status)}
          >
            {ACTIONS[status]}
          </button>
        ))}
      {update.isError && <ErrorMessage error={update.error} />}
    </div>
  );
}
