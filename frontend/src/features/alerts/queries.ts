import {
  alertRuleSchema,
  type AlertRule,
  type CreateAlertRuleInput,
  type UpdateAlertRuleInput,
} from "@devpulse/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { request, requestNothing } from "../../api/client.js";

const alertsKey = (projectId: string) => ["alerts", projectId] as const;
const alertsPath = (projectId: string) => `/projects/${encodeURIComponent(projectId)}/alerts`;

export const useAlertRules = (projectId: string) =>
  useQuery({
    queryKey: alertsKey(projectId),
    queryFn: () => request(alertRuleSchema.array(), alertsPath(projectId)),
    refetchInterval: 15_000,
  });

/** Refreshes the list after each change. The change counts as pending until the new list is there. */
function useAlertChange<Input, Output>(projectId: string, mutationFn: (input: Input) => Promise<Output>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => client.invalidateQueries({ queryKey: alertsKey(projectId) }),
  });
}

export const useCreateAlertRule = (projectId: string) =>
  useAlertChange(projectId, (body: CreateAlertRuleInput) =>
    request(alertRuleSchema, alertsPath(projectId), { method: "POST", body }),
  );

/** Shows the change at once, also when another one is still being saved. */
export function useUpdateAlertRule(projectId: string, ruleId: string) {
  const client = useQueryClient();
  const queryKey = alertsKey(projectId);
  const mutationKey = ["update-alert", projectId];
  return useMutation({
    mutationKey,
    mutationFn: (body: UpdateAlertRuleInput) =>
      request(alertRuleSchema, `${alertsPath(projectId)}/${ruleId}`, { method: "PATCH", body }),
    onMutate: async (change) => {
      await client.cancelQueries({ queryKey });
      client.setQueryData<AlertRule[]>(queryKey, (rules) =>
        rules?.map((rule) => (rule.id === ruleId ? ({ ...rule, ...change } as AlertRule) : rule)),
      );
    },
    // Only after the last change, or the list would bring back the old value of one that is still on its way.
    onSettled: () => (client.isMutating({ mutationKey }) === 1 ? client.invalidateQueries({ queryKey }) : undefined),
  });
}

export const useDeleteAlertRule = (projectId: string) =>
  useAlertChange(projectId, (rule: AlertRule) => requestNothing(`${alertsPath(projectId)}/${rule.id}`, "DELETE"));

const testResultSchema = z.object({ ok: z.boolean(), error: z.string().nullable() });

export const useTestAlertRule = (projectId: string, ruleId: string) =>
  useMutation({
    mutationFn: () => request(testResultSchema, `${alertsPath(projectId)}/${ruleId}/test`, { method: "POST" }),
  });
