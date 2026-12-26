import type { StatsPeriod } from "@devpulse/shared";

const STEPS = [1, 2, 4, 6, 8, 10];

/** Round axis values from 0 to at least `max`. */
export function axisTicks(max: number): number[] {
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(max, 1)));
  const top = STEPS.map((step) => step * magnitude).find((value) => value >= max)!;
  return top === 1 ? [0, 1] : [0, top / 2, top];
}

const hour = new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const day = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });
const weekday = new Intl.DateTimeFormat("en", { weekday: "short", month: "short", day: "numeric" });

/** The short form is for the axis, the long one for the tooltip and the table. */
export function bucketLabel(start: string, period: StatsPeriod, form: "short" | "long"): string {
  const date = new Date(start);
  if (period !== "24h") return (form === "short" ? day : weekday).format(date);
  return form === "short" ? hour.format(date) : `${day.format(date)}, ${hour.format(date)}`;
}

/** How many columns share one axis label. */
export const LABEL_EVERY: Record<StatsPeriod, number> = { "24h": 6, "7d": 1, "30d": 7 };
