import type { AlertRule } from "@devpulse/shared";
import { useRef } from "react";
import { ErrorMessage } from "../../components/ErrorMessage.js";
import { AlertRuleItem } from "./AlertRuleItem.js";
import { CreateAlert } from "./CreateAlert.js";
import { useAlertRules, useDeleteAlertRule } from "./queries.js";
import "./alerts.css";

const MAX_RULES = 10;

/** The alert rules of a project, as a section of its settings page. */
export function AlertSettings({ projectId }: { projectId: string }) {
  const rules = useAlertRules(projectId);
  const remove = useDeleteAlertRule(projectId);
  const heading = useRef<HTMLHeadingElement>(null);

  function confirmDelete(rule: AlertRule) {
    if (!window.confirm(`Delete the alert to ${rule.url}?`)) return;
    // The button that had the focus is gone afterwards.
    remove.mutate(rule, { onSuccess: () => heading.current?.focus() });
  }

  return (
    <section className="alerts" aria-labelledby="alerts-heading">
      <h2 id="alerts-heading" ref={heading} tabIndex={-1}>
        Alerts
      </h2>
      <p className="hint">
        DevPulse can call a webhook when an issue is new, or when a resolved issue returns. Slack and Discord webhooks work
        as they are.
      </p>
      {rules.isPending && <p className="loading">Loading alerts…</p>}
      {rules.isError && <ErrorMessage error={rules.error} onRetry={() => rules.refetch()} />}
      {remove.isError && <ErrorMessage error={remove.error} />}
      {rules.data && rules.data.length > 0 && (
        <ul className="alert-list">
          {rules.data.map((rule) => (
            <AlertRuleItem
              key={rule.id}
              projectId={projectId}
              rule={rule}
              deleting={remove.isPending && remove.variables.id === rule.id}
              onDelete={() => confirmDelete(rule)}
            />
          ))}
        </ul>
      )}
      {rules.data &&
        (rules.data.length < MAX_RULES ? (
          <CreateAlert projectId={projectId} />
        ) : (
          <p className="hint">A project can have up to {MAX_RULES} alerts. Delete one to add another.</p>
        ))}
    </section>
  );
}
