import type { SourceMapSettings as Settings } from "@devpulse/shared";
import { useRef } from "react";
import { CopyButton } from "../../components/CopyButton.js";
import { ErrorMessage } from "../../components/ErrorMessage.js";
import { Time } from "../../components/Time.js";
import {
  useCreateUploadToken,
  useDeleteSourceMaps,
  useRemoveUploadToken,
  useSourceMapSettings,
} from "./queries.js";
import "./source-maps.css";

/** The upload token and the stored source maps, as a section of the settings page. */
export function SourceMapSettings({ projectId }: { projectId: string }) {
  const settings = useSourceMapSettings(projectId);
  return (
    <section aria-labelledby="source-maps-heading">
      <h2 id="source-maps-heading" tabIndex={-1}>
        Source maps
      </h2>
      <p>
        Upload the source maps of a release, and stack traces show your original files, lines and functions instead of
        minified code. This needs a secret upload token, because the API key is public.
      </p>
      {settings.isPending && <p className="loading">Loading source maps…</p>}
      {settings.isError && <ErrorMessage error={settings.error} onRetry={() => settings.refetch()} />}
      {settings.data && <TokenAndMaps projectId={projectId} settings={settings.data} />}
    </section>
  );
}

const megabytes = (bytes: number) => Math.max(bytes / 1_000_000, 0.1).toLocaleString("en", { maximumFractionDigits: 1 });
const count = (n: number, noun: string) => `${n.toLocaleString("en")} ${noun}${n === 1 ? "" : "s"}`;

function TokenAndMaps({ projectId, settings }: { projectId: string; settings: Settings }) {
  const create = useCreateUploadToken(projectId);
  const remove = useRemoveUploadToken(projectId);
  const deleteMaps = useDeleteSourceMaps(projectId);
  const createButton = useRef<HTMLButtonElement>(null);
  const { token, files, releases, bytes, maxBytes, retentionDays } = settings;
  const busy = create.isPending || remove.isPending || deleteMaps.isPending;
  const command = `npx --no devpulse-upload dist --release 1.2.0 --endpoint ${window.location.origin}`;
  // The button that had the focus is gone afterwards.
  const onSuccess = () => createButton.current?.focus();

  function createToken() {
    if (token && !window.confirm("Replace the upload token? The old one stops working immediately.")) return;
    remove.reset();
    create.mutate();
  }

  function removeToken() {
    if (!window.confirm("Remove the upload token? Uploads fail until you create a new one. Source maps stay.")) return;
    create.reset();
    remove.mutate(undefined, { onSuccess });
  }

  function deleteAllMaps() {
    if (!window.confirm("Delete all source maps of this project? Stack traces show minified code again.")) return;
    deleteMaps.mutate(undefined, { onSuccess });
  }

  return (
    <>
      {token && !create.data && (
        <p>
          The upload token was created <Time value={token.createdAt} />. It cannot be shown again.
        </p>
      )}
      <div role="status">
        {create.data && <p>This is your new upload token. Copy it now, because it is not shown again.</p>}
        {remove.isSuccess && !token && <p>The upload token was removed.</p>}
      </div>
      {create.data && (
        <p className="api-key">
          <code>{create.data.token}</code>
        </p>
      )}
      <div className="button-row">
        {create.data && <CopyButton text={create.data.token} label="Copy token" />}
        <button type="button" ref={createButton} aria-disabled={busy} onClick={() => !busy && createToken()}>
          {token ? "Replace token…" : "Create upload token"}
        </button>
        {token && (
          <button type="button" disabled={busy} onClick={removeToken}>
            Remove token…
          </button>
        )}
      </div>
      {token && (
        <>
          <p>
            Run this in your app after each build, with the token in the environment variable{" "}
            <code>DEVPULSE_UPLOAD_TOKEN</code>. The release must be the one that your app passes to <code>init</code>. More
            in <code>packages/sdk/README.md</code>.
          </p>
          <pre tabIndex={0}>{command}</pre>
          <CopyButton text={command} label="Copy command" />
        </>
      )}
      <p className="hint source-map-usage">
        {files === 0
          ? "No source maps are stored."
          : `${count(files, "source map")} from ${count(releases, "release")}, using ${megabytes(bytes)} of ${megabytes(maxBytes)} MB.`}{" "}
        They are deleted {retentionDays} days after their last upload.
      </p>
      {files > 0 && (
        <button type="button" disabled={busy} onClick={deleteAllMaps}>
          Delete all source maps…
        </button>
      )}
      {[create, remove, deleteMaps].map(({ error }, index) => error && <ErrorMessage key={index} error={error} />)}
    </>
  );
}
