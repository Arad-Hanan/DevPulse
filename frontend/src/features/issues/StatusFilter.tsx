import { issueStatusSchema, type IssueStatus } from "@devpulse/shared";
import { Link } from "react-router";
import { STATUS_LABELS } from "./status.js";

export type Filter = IssueStatus | "ALL";

export const parseFilter = (value: string | null): Filter =>
  value === "ALL" ? "ALL" : (issueStatusSchema.safeParse(value).data ?? "UNRESOLVED");

export function StatusFilter({ current }: { current: Filter }) {
  return (
    <nav className="filter" aria-label="Filter by status">
      {([...issueStatusSchema.options, "ALL"] as const).map((value) => (
        <Link key={value} to={`?status=${value}`} replace aria-current={value === current ? "page" : undefined}>
          {value === "ALL" ? "All" : STATUS_LABELS[value]}
        </Link>
      ))}
    </nav>
  );
}
