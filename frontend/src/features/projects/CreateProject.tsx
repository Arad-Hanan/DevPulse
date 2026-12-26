import { useNavigate } from "react-router";
import { useCreateProject } from "../../api/queries.js";
import { ErrorMessage } from "../../components/ErrorMessage.js";

export function CreateProject() {
  const create = useCreateProject();
  const navigate = useNavigate();

  return (
    <form
      className="inline-form"
      onSubmit={(event) => {
        event.preventDefault();
        const name = String(new FormData(event.currentTarget).get("name"));
        create.mutate(name, { onSuccess: (project) => navigate(`/projects/${project.id}`) });
      }}
    >
      <label>
        New project name
        <input name="name" required maxLength={100} pattern=".*\S.*" autoComplete="off" />
      </label>
      <button type="submit" className="primary" disabled={create.isPending}>
        Create project
      </button>
      {create.isError && <ErrorMessage error={create.error} />}
    </form>
  );
}
