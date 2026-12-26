import type { IssueStatus } from "@devpulse/shared";

export const STATUS_LABELS: Record<IssueStatus, string> = {
  UNRESOLVED: "Unresolved",
  RESOLVED: "Resolved",
  IGNORED: "Ignored",
};
