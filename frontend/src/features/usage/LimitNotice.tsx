import { usageSchema } from "@devpulse/shared";
import { useQuery } from "@tanstack/react-query";
import { request } from "../../api/client.js";
import { fullTime } from "../../lib/time.js";
import "./usage.css";

/** Says that new events are being refused. Otherwise a quiet project would look like a healthy one. */
export function LimitNotice() {
  const { data } = useQuery({
    queryKey: ["usage"],
    queryFn: () => request(usageSchema, "/usage"),
    refetchInterval: 60_000,
  });
  return (
    <div role="status">
      {data?.refusedUntil && (
        <p className="limit-notice">
          <strong>New errors are not being recorded.</strong> Your projects reached the limit of{" "}
          {(data.maxBytes / 1_000_000).toLocaleString("en")} MB of event data in 24 hours. Recording continues after{" "}
          <time dateTime={data.refusedUntil}>{fullTime(data.refusedUntil)}</time>. Until then, look for an error that
          repeats very often.
        </p>
      )}
    </div>
  );
}
