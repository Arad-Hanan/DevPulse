import type { Project } from "@devpulse/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { ErrorMessage } from "../../components/ErrorMessage.js";
import { forgetProject, useDeleteProject } from "./queries.js";

/** Pages show several spaces in a row as one. */
const asShown = (name: string) => name.replace(/\s+/g, " ").trim();

export function DeleteProject({ project }: { project: Project }) {
  const client = useQueryClient();
  const remove = useDeleteProject(project.id);
  const navigate = useNavigate();
  const [typed, setTyped] = useState("");
  const deleted = useRef(false);

  // Only when this page closes, because until then it still shows the project.
  useEffect(
    () => () => {
      if (deleted.current) forgetProject(client, project.id);
    },
    [client, project.id],
  );

  return (
    <section>
      <h2>Delete project</h2>
      <p>This deletes the project with all its issues and events. It cannot be undone.</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          remove.mutate(undefined, {
            onSuccess: () => {
              deleted.current = true;
              navigate("/projects", { replace: true });
            },
          });
        }}
      >
        <label>
          Type “{asShown(project.name)}” to confirm
          <input
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            readOnly={remove.isPending}
          />
        </label>
        <div className="button-row">
          <button
            type="submit"
            className="danger"
            disabled={asShown(typed) !== asShown(project.name) || remove.isPending || remove.isSuccess}
          >
            Delete project
          </button>
          <span role="status">{remove.isPending && "Deleting… This can take a while for a large project."}</span>
        </div>
        {remove.isError && <ErrorMessage error={remove.error} />}
      </form>
    </section>
  );
}
