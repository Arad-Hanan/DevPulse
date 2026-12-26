import type { EventStats, StatsPeriod } from "@devpulse/shared";
import { useState, type KeyboardEvent } from "react";
import { axisTicks, bucketLabel, LABEL_EVERY } from "../../lib/chart.js";

const compact = new Intl.NumberFormat("en", { notation: "compact" });
const events = (count: number) => `${count.toLocaleString("en")} ${count === 1 ? "event" : "events"}`;

export function EventChart({ buckets, period }: { buckets: EventStats["buckets"]; period: StatsPeriod }) {
  const [active, setActive] = useState<number>();
  const ticks = axisTicks(Math.max(...buckets.map((bucket) => bucket.count)));
  const top = ticks.at(-1)!;
  const selected = active === undefined ? undefined : buckets[active];
  const latest = buckets.length - 1;
  const spoken = selected ?? buckets[latest]!;

  function onKeyDown(event: KeyboardEvent) {
    const step = { ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    setActive((index = latest) => Math.min(Math.max(index + step, 0), latest));
  }

  return (
    <div className="chart">
      <div className="chart-axis" aria-hidden="true">
        {ticks.map((tick) => (
          <span key={tick} style={{ bottom: `${(tick / top) * 100}%` }}>
            {top >= 10_000 ? compact.format(tick) : tick.toLocaleString("en")}
          </span>
        ))}
      </div>
      <div
        className="chart-plot"
        // Announces the value of each column as the arrow keys move between them.
        role="slider"
        aria-label="Events over time"
        aria-valuemin={0}
        aria-valuemax={latest}
        aria-valuenow={active ?? latest}
        aria-valuetext={`${events(spoken.count)}, ${bucketLabel(spoken.start, period, "long")}`}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onFocus={() => setActive((index) => index ?? latest)}
        onBlur={() => setActive(undefined)}
        onPointerLeave={() => setActive(undefined)}
      >
        {ticks.map((tick) => (
          <div key={tick} className="chart-line" style={{ bottom: `${(tick / top) * 100}%` }} />
        ))}
        {buckets.map((bucket, index) => (
          <div
            key={bucket.start}
            className="chart-slot"
            data-active={index === active}
            onPointerEnter={() => setActive(index)}
          >
            {bucket.count > 0 && <div className="chart-column" style={{ height: `${(bucket.count / top) * 100}%` }} />}
            {index % LABEL_EVERY[period] === 0 && (
              <span className="chart-label">{bucketLabel(bucket.start, period, "short")}</span>
            )}
          </div>
        ))}
        {selected && active !== undefined && (
          <div
            className="chart-tooltip"
            style={
              active < buckets.length / 2
                ? { left: `${(active / buckets.length) * 100}%` }
                : { right: `${(1 - (active + 1) / buckets.length) * 100}%` }
            }
          >
            <strong>{events(selected.count)}</strong>
            <span>{bucketLabel(selected.start, period, "long")}</span>
          </div>
        )}
      </div>
    </div>
  );
}
