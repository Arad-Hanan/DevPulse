import { eventStackSchema, sourceMapSettingsSchema, uploadTokenSchema, type Event } from "@devpulse/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { request, requestNothing } from "../../api/client.js";

const settingsKey = (projectId: string) => ["source-maps", projectId] as const;
const settingsPath = (projectId: string) => `/projects/${encodeURIComponent(projectId)}/source-maps`;

export const useSourceMapSettings = (projectId: string) =>
  useQuery({
    queryKey: settingsKey(projectId),
    queryFn: () => request(sourceMapSettingsSchema, settingsPath(projectId)),
  });

/** Refreshes the settings after each change. The change counts as pending until the new ones are there. */
function useSettingsChange<Output>(projectId: string, mutationFn: () => Promise<Output>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => client.invalidateQueries({ queryKey: settingsKey(projectId) }),
  });
}

export const useCreateUploadToken = (projectId: string) =>
  useSettingsChange(projectId, () => request(uploadTokenSchema, `${settingsPath(projectId)}/token`, { method: "POST" }));

export const useRemoveUploadToken = (projectId: string) =>
  useSettingsChange(projectId, () => requestNothing(`${settingsPath(projectId)}/token`, "DELETE"));

export const useDeleteSourceMaps = (projectId: string) =>
  useSettingsChange(projectId, () => requestNothing(settingsPath(projectId), "DELETE"));

/** The stack trace with the original files. Not refreshed on live updates, because an event never changes. */
export const useOriginalStack = (event: Event) =>
  useQuery({
    queryKey: ["original-stack", event.id],
    queryFn: () => request(eventStackSchema, `/issues/${event.issueId}/events/${event.id}/stack`),
    enabled: event.stackTrace !== null,
  });
