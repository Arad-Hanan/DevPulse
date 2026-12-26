import type { Project } from "@devpulse/shared";
import { useRef, useState } from "react";
import { CopyButton } from "../../components/CopyButton.js";
import { ErrorMessage } from "../../components/ErrorMessage.js";
import { useReplaceKey } from "./queries.js";

export function ReplaceKey({ project }: { project: Project }) {
  const replace = useReplaceKey(project.id);
  const [confirming, setConfirming] = useState(false);
  const openButton = useRef<HTMLButtonElement>(null);

  function close() {
    setConfirming(false);
    // The focused button disappears, so keyboard users continue from the one that opened the question.
    openButton.current?.focus();
  }

  return (
    <section>
      <h2>API key</h2>
      <p className="api-key">
        <code>{project.apiKey}</code>
      </p>
      <div className="button-row">
        <CopyButton text={project.apiKey} label="Copy API key" />
        <button
          type="button"
          ref={openButton}
          aria-expanded={confirming}
          onClick={() => {
            replace.reset();
            setConfirming(!confirming);
          }}
        >
          Replace key…
        </button>
      </div>
      {confirming && (
        <div className="confirm" role="group" aria-label="Replace the API key?">
          <p id="replace-warning">
            The old key stops working immediately. Apps that use it stop reporting errors until you give them the new key.
          </p>
          <div className="button-row">
            <button
              type="button"
              className="danger"
              aria-describedby="replace-warning"
              disabled={replace.isPending}
              onClick={() => replace.mutate(undefined, { onSuccess: close })}
            >
              Replace key now
            </button>
            <button type="button" disabled={replace.isPending} onClick={close}>
              Cancel
            </button>
          </div>
          {replace.isError && <ErrorMessage error={replace.error} />}
        </div>
      )}
      <p role="status">{replace.isSuccess && "Key replaced. Update your apps with the new key above."}</p>
    </section>
  );
}
