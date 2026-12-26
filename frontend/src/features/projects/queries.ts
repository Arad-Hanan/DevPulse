import { projectSchema, type Project, type UpdateProjectInput } from "@devpulse/shared";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { request, requestNothing } from "../../api/client.js";
import { keys } from "../../api/queries.js";

const path = (id: string) => `/projects/${encodeURIComponent(id)}`;

async function showChangedProject(client: QueryClient, project: Project) {
  // An answer that is still on its way may hold the old values.
  await client.cancelQueries({ queryKey: keys.project(project.id) });
  client.setQueryData(keys.project(project.id), project);
  void client.invalidateQueries({ queryKey: keys.projects, exact: true });
}

export function useUpdateProject(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateProjectInput) => request(projectSchema, path(id), { method: "PATCH", body }),
    onSuccess: (project) => showChangedProject(client, project),
  });
}

export function useReplaceKey(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => request(projectSchema, `${path(id)}/rotate-key`, { method: "POST" }),
    onSuccess: (project) => showChangedProject(client, project),
  });
}

export function useDeleteProject(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => requestNothing(path(id), "DELETE"),
    onSuccess: () => {
      client.setQueryData<Project[]>(keys.projects, (projects) => projects?.filter((project) => project.id !== id));
      void client.invalidateQueries({ queryKey: keys.projects, exact: true });
      forgetProject(client, id);
    },
    // The key is replaced before anything is deleted, so it may have changed.
    onError: () => client.invalidateQueries({ queryKey: keys.project(id) }),
  });
}

/** Drops what is cached for a deleted project, except what is on screen: that would be loaded again and fail. */
export function forgetProject(client: QueryClient, id: string) {
  client.removeQueries({
    type: "inactive",
    // Issues and events are stored without their project, so all of them are dropped.
    predicate: ({ queryKey }) => queryKey.includes(id) || ["issue", "events", "original-stack"].includes(String(queryKey[0])),
  });
}
