import { issueStatusSchema, type IssueStatus } from "@devpulse/shared";
import { Link, useSearchParams } from "react-router";
import { STATUS_LABELS } from "./status.js";

export type Filter = IssueStatus | "ALL";

export const parseFilter = (value: string | null): Filter =>
  value === "ALL" ? "ALL" : (issueStatusSchema.safeParse(value).data ?? "UNRESOLVED");

export function StatusFilter({ current }: { current: Filter }) {
  const [params] = useSearchParams();
  const withStatus = (status: Filter) => {
    const next = new URLSearchParams(params);
    next.set("status", status);
    return `?${next}`;
  };
  return (
    <nav className="filter" aria-label="Filter by status">
      {([...issueStatusSchema.options, "ALL"] as const).map((value) => (
        <Link key={value} to={withStatus(value)} replace aria-current={value === current ? "page" : undefined}>
          {value === "ALL" ? "All" : STATUS_LABELS[value]}
        </Link>
      ))}
    </nav>
  );
}
