import { statsPeriodSchema, type StatsPeriod } from "@devpulse/shared";
import { useState } from "react";
import { useEventStats } from "../../api/queries.js";
import { ErrorMessage } from "../../components/ErrorMessage.js";
import { bucketLabel } from "../../lib/chart.js";
import { EventChart } from "./EventChart.js";

const PERIODS: Record<StatsPeriod, { label: string; days: number }> = {
  "24h": { label: "24 hours", days: 1 },
  "7d": { label: "7 days", days: 7 },
  "30d": { label: "30 days", days: 30 },
};

export function EventStatsPanel({ source, id }: { source: "projects" | "issues"; id: string }) {
  const [period, setPeriod] = useState<StatsPeriod>("24h");
  const stats = useEventStats(source, id, period);
  const total = stats.data?.buckets.reduce((sum, bucket) => sum + bucket.count, 0);

  return (
    <section className="stats" aria-labelledby="stats-heading">
      <div className="stats-head">
        <h2 id="stats-heading">Events over time</h2>
        <div className="periods" role="group" aria-label="Period">
          {statsPeriodSchema.options.map((value) => (
            <button key={value} type="button" aria-pressed={value === period} onClick={() => setPeriod(value)}>
              {PERIODS[value].label}
            </button>
          ))}
        </div>
      </div>
      {stats.isError && <ErrorMessage error={stats.error} onRetry={() => stats.refetch()} />}
      {stats.isPending && <p className="chart-placeholder">Loading events…</p>}
      {stats.data && (
        <div className={stats.isPlaceholderData ? "updating" : undefined}>
          <p className="hint">
            {total!.toLocaleString("en")} in the last {PERIODS[stats.data.period].label}
            {stats.data.retentionDays < PERIODS[stats.data.period].days &&
              `. Events older than ${stats.data.retentionDays} days are deleted and not shown`}
          </p>
          <EventChart key={stats.data.period} buckets={stats.data.buckets} period={stats.data.period} />
          <details className="chart-table">
            <summary>Show as table</summary>
            <table>
              <thead>
                <tr>
                  <th scope="col">{stats.data.period === "24h" ? "Hour" : "Day"}</th>
                  <th scope="col" className="number">
                    Events
                  </th>
                </tr>
              </thead>
              <tbody>
                {stats.data.buckets.toReversed().map((bucket) => (
                  <tr key={bucket.start}>
                    <td>{bucketLabel(bucket.start, stats.data.period, "long")}</td>
                    <td className="number">{bucket.count.toLocaleString("en")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </div>
      )}
    </section>
  );
}
