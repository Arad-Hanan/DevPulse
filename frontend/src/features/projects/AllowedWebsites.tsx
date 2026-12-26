import { updateProjectSchema, type Project } from "@devpulse/shared";
import { useState } from "react";
import { ErrorMessage } from "../../components/ErrorMessage.js";
import { useUpdateProject } from "./queries.js";

/** Reads one address per line and says which lines are wrong. */
function parseWebsites(text: string): { websites: string[]; problems: string[] } {
  const websites: string[] = [];
  const problems: string[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    const website = line.trim();
    if (!website) continue;
    websites.push(website);
    const result = updateProjectSchema.safeParse({ allowedOrigins: [website] });
    if (!result.success) problems.push(`Line ${index + 1}, “${website}”: ${result.error.issues[0]!.message}`);
  }
  // Each line is fine by itself, so only their number can be wrong.
  if (problems.length === 0 && !updateProjectSchema.safeParse({ allowedOrigins: websites }).success) {
    problems.push("That is too many websites. The limit is 50.");
  }
  return { websites, problems };
}

export function AllowedWebsites({ project }: { project: Project }) {
  const update = useUpdateProject(project.id);
  const [text, setText] = useState(project.allowedOrigins.join("\n"));
  const [problems, setProblems] = useState<string[]>([]);

  return (
    <section>
      <h2>Allowed websites</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const parsed = parseWebsites(text);
          setProblems(parsed.problems);
          if (parsed.problems.length > 0) return;
          update.mutate(
            { allowedOrigins: parsed.websites },
            { onSuccess: ({ allowedOrigins }) => setText(allowedOrigins.join("\n")) },
          );
        }}
      >
        <label>
          Websites that may send errors, one per line
          <textarea
            rows={4}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setProblems([]);
              update.reset();
            }}
            placeholder="https://shop.example.com"
            spellCheck={false}
            autoCapitalize="none"
            readOnly={update.isPending}
            aria-invalid={problems.length > 0}
            aria-describedby={problems.length > 0 ? "websites-problems websites-hint" : "websites-hint"}
          />
        </label>
        <div id="websites-problems" className="error" role="alert">
          {problems.map((problem) => (
            <p key={problem}>{problem}</p>
          ))}
        </div>
        <p id="websites-hint" className="hint">
          Leave this empty to allow every website. The list keeps other websites from using your key. It does not stop
          someone who writes their own program, because programs outside a browser, such as Node.js apps, are always accepted.
        </p>
        <div className="button-row">
          <button type="submit" className="primary" disabled={update.isPending}>
            Save websites
          </button>
          <span role="status">{update.isSuccess && "Websites saved"}</span>
        </div>
        {update.isError && <ErrorMessage error={update.error} />}
      </form>
    </section>
  );
}
