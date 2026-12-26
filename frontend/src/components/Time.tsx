import { fullTime, timeAgo } from "../lib/time.js";

export const Time = ({ value }: { value: string }) => (
  <time dateTime={value} title={fullTime(value)}>
    {timeAgo(value)}
  </time>
);
