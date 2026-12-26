import type { Event, EventStack } from "@devpulse/shared";
import { useState } from "react";
import { Link } from "react-router";
import { ErrorMessage } from "../../components/ErrorMessage.js";
import { useOriginalStack } from "./queries.js";
import "./source-maps.css";

/** The original stack trace when there is one, with a way to see the reported one. */
export function StackTrace({ event, projectId }: { event: Event; projectId: string }) {
  const original = useOriginalStack(event);
  const [showReported, setShowReported] = useState(false);
  const translated = original.data?.stackTrace;

  return (
    <>
      <div className="stack-head">
        <h3>Stack trace</h3>
        {translated && (
          <div className="periods" role="group" aria-label="Version of the stack trace">
            <button type="button" aria-pressed={!showReported} onClick={() => setShowReported(false)}>
              Original code
            </button>
            <button type="button" aria-pressed={showReported} onClick={() => setShowReported(true)}>
              As reported
            </button>
          </div>
        )}
      </div>
      {event.stackTrace ? (
        <pre tabIndex={0}>{translated && !showReported ? translated : event.stackTrace}</pre>
      ) : (
        <p className="hint">This error had no stack trace.</p>
      )}
      {original.data?.minified && !translated && (
        <p className="hint stack-hint">
          <Explanation stack={original.data} release={event.release} />{" "}
          <Link to={`/projects/${projectId}/settings`}>Set up source maps</Link>
        </p>
      )}
      {original.isError && <ErrorMessage error={original.error} onRetry={() => original.refetch()} />}
    </>
  );
}

function Explanation({ stack: { reason, file }, release }: { stack: EventStack; release: string | null }) {
  if (reason === "no_release") {
    return (
      <>
        This code seems to be minified. To see the original files and lines, pass a <code>release</code> to{" "}
        <code>init</code> in your app and upload the source maps of each release.
      </>
    );
  }
  if (reason === "no_maps") {
    return (
      <>
        This code seems to be minified, and release “{release}” has no source maps. Upload them to see the original files
        and lines, also for this error.
      </>
    );
  }
  if (reason === "no_match") {
    return (
      <>
        Release “{release}” has source maps, but none for <code>{file}</code>. Upload the whole build folder, so that the
        path of the file in the folder is also the end of its address.
      </>
    );
  }
  return (
    <>
      The source map of <code>{file}</code> does not fit this error. Upload the source maps of the build that is in use.
    </>
  );
}
