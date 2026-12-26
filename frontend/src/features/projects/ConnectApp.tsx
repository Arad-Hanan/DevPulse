import type { Project } from "@devpulse/shared";
import { CopyButton } from "../../components/CopyButton.js";

export function ConnectApp({ project, defaultOpen }: { project: Project; defaultOpen: boolean }) {
  const snippet = `import { init } from "@devpulse/sdk";

init({
  apiKey: "${project.apiKey}",
  endpoint: "${window.location.origin}",
});`;

  return (
    <details className="connect" open={defaultOpen}>
      <summary>Connect an app</summary>
      <p>
        Install the SDK first. The package is not on npm yet, so follow the steps in <code>docs/getting-started.md</code>.
      </p>
      <p>Run this as early as possible when your app starts. The key can only send errors, so it is safe in a browser.</p>
      <pre>{snippet}</pre>
      <div className="button-row">
        <CopyButton text={snippet} label="Copy code" />
        <CopyButton text={project.apiKey} label="Copy API key" />
      </div>
    </details>
  );
}
