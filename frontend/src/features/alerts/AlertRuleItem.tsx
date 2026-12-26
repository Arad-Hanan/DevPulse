import type { AlertReason, AlertRule } from "@devpulse/shared";
import { useId, useState } from "react";
import { CopyButton } from "../../components/CopyButton.js";
import { ErrorMessage } from "../../components/ErrorMessage.js";
import { Time } from "../../components/Time.js";
import { useTestAlertRule, useUpdateAlertRule } from "./queries.js";

const REASONS: Record<AlertReason, string> = { NEW: "new issue", RETURNED: "returned issue" };

interface AlertRuleItemProps {
  projectId: string;
  rule: AlertRule;
  deleting: boolean;
  onDelete: () => void;
}

export function AlertRuleItem({ projectId, rule, deleting, onDelete }: AlertRuleItemProps) {
  const update = useUpdateAlertRule(projectId, rule.id);
  const test = useTestAlertRule(projectId, rule.id);
  const [showSecret, setShowSecret] = useState(false);
  const secretId = useId();
  // Shows a change at once. The boxes stay enabled meanwhile, because disabling one takes the focus away from it.
  const shown = update.isPending ? { ...rule, ...update.variables } : rule;

  const checkbox = (name: "enabled" | "onNew" | "onReturned", label: string) => (
    <label className="check">
      <input type="checkbox" checked={shown[name]} onChange={(event) => update.mutate({ [name]: event.target.checked })} />
      {label}
    </label>
  );

  return (
    <li>
      <fieldset>
        <legend>{rule.url}</legend>
        <div className="alert-options">
          {checkbox("enabled", "Turned on")}
          {checkbox("onNew", "New issues")}
          {checkbox("onReturned", "Returned issues")}
        </div>
        {update.isError && <ErrorMessage error={update.error} />}
        <LastAlert last={rule.lastDelivery} />
        <div className="button-row">
          <button type="button" disabled={test.isPending} onClick={() => test.mutate()}>
            {test.isPending ? "Sending…" : "Send a test"}
          </button>
          <button
            type="button"
            aria-expanded={showSecret}
            aria-controls={secretId}
            onClick={() => setShowSecret(!showSecret)}
          >
            {showSecret ? "Hide signing secret" : "Show signing secret"}
          </button>
          <button type="button" className="alert-delete" disabled={deleting} onClick={onDelete}>
            Delete
          </button>
        </div>
        <p role="status" className="alert-result">
          {test.data && (test.data.ok ? "The test was delivered." : `The test failed. ${test.data.error}.`)}
        </p>
        {test.isError && <ErrorMessage error={test.error} />}
        <div id={secretId} hidden={!showSecret}>
          {showSecret && (
            <>
              <pre>{rule.secret}</pre>
              <CopyButton text={rule.secret} label="Copy secret" />
              <p className="hint">
                To check that a request came from DevPulse, calculate the HMAC-SHA256 of the{" "}
                <code>X-DevPulse-Timestamp</code> header, a dot and the raw body with this secret. The result in hex, after{" "}
                <code>sha256=</code>, must equal the <code>X-DevPulse-Signature</code> header. Slack and Discord do not need
                this.
              </p>
            </>
          )}
        </div>
      </fieldset>
    </li>
  );
}

function LastAlert({ last }: { last: AlertRule["lastDelivery"] }) {
  if (!last) return <p className="hint">No alerts yet.</p>;
  return (
    <p className={last.status === "FAILED" ? "alert-failed" : "hint"}>
      Last alert: {REASONS[last.reason]}, <Time value={last.createdAt} />.{" "}
      {last.status === "SENT" && "Delivered."}
      {last.status === "FAILED" && `Not delivered. ${last.error ?? "Unknown error"}.`}
      {last.status === "PENDING" && (last.error ? `${last.error}. Trying again soon.` : "Waiting to be sent.")}
    </p>
  );
}
