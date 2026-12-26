import { ErrorMessage } from "../../components/ErrorMessage.js";
import { useCreateAlertRule } from "./queries.js";

export function CreateAlert({ projectId }: { projectId: string }) {
  const create = useCreateAlertRule(projectId);
  return (
    <form
      className="alert-form"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        const input = { url: String(data.get("url")), onNew: data.has("onNew"), onReturned: data.has("onReturned") };
        create.mutate(input, { onSuccess: () => form.reset() });
      }}
    >
      <h3>Add an alert</h3>
      <label>
        Webhook address
        <input name="url" type="url" required maxLength={2_000} autoComplete="off" placeholder="https://" readOnly={create.isPending} />
      </label>
      <fieldset>
        <legend>Send it when</legend>
        <label className="check">
          <input name="onNew" type="checkbox" defaultChecked />
          An issue is new
        </label>
        <label className="check">
          <input name="onReturned" type="checkbox" defaultChecked />
          A resolved issue returns
        </label>
      </fieldset>
      <button type="submit" className="primary" disabled={create.isPending}>
        Add alert
      </button>
      {create.isError && <ErrorMessage error={create.error} />}
    </form>
  );
}
