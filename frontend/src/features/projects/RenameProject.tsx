import type { Project } from "@devpulse/shared";
import { ErrorMessage } from "../../components/ErrorMessage.js";
import { useUpdateProject } from "./queries.js";

export function RenameProject({ project }: { project: Project }) {
  const update = useUpdateProject(project.id);

  return (
    <section>
      <h2>Name</h2>
      <form
        onChange={() => update.reset()}
        onSubmit={(event) => {
          event.preventDefault();
          update.mutate({ name: String(new FormData(event.currentTarget).get("name")) });
        }}
      >
        <label>
          Project name
          <input
            name="name"
            defaultValue={project.name}
            required
            maxLength={100}
            pattern=".*\S.*"
            autoComplete="off"
            readOnly={update.isPending}
          />
        </label>
        <div className="button-row">
          <button type="submit" className="primary" disabled={update.isPending}>
            Save name
          </button>
          <span role="status">{update.isSuccess && "Name saved"}</span>
        </div>
        {update.isError && <ErrorMessage error={update.error} />}
      </form>
    </section>
  );
}
