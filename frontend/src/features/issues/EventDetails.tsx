import type { Event } from "@devpulse/shared";
import { shorten } from "../../lib/text.js";
import { fullTime } from "../../lib/time.js";

// Reported URLs come from outside, so they are shown as text and never as links.
export const EventDetails = ({ event }: { event: Event }) => (
  <section aria-labelledby="event-heading">
    <h2 id="event-heading">Occurrence at {fullTime(event.timestamp)}</h2>
    <dl className="facts">
      <dt>Message</dt>
      <dd>{event.message || "No message"}</dd>
      <dt>URL</dt>
      <dd>{event.url ?? "Not reported"}</dd>
      <dt>Browser</dt>
      <dd>{event.browser ?? "Not reported"}</dd>
      {event.environment && (
        <>
          <dt>Environment</dt>
          <dd>{event.environment}</dd>
        </>
      )}
      {event.release && (
        <>
          <dt>Release</dt>
          <dd>{event.release}</dd>
        </>
      )}
    </dl>
    <h3>Stack trace</h3>
    {event.stackTrace ? <pre tabIndex={0}>{event.stackTrace}</pre> : <p className="hint">This error had no stack trace.</p>}
    {event.payload !== null && (
      <>
        <h3>Extra data</h3>
        <pre tabIndex={0}>{shorten(JSON.stringify(event.payload, null, 2))}</pre>
      </>
    )}
  </section>
);
