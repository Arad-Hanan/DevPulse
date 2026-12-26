import { createAlertRuleSchema, updateAlertRuleSchema } from "@devpulse/shared";
import { Router } from "express";
import { rateLimit } from "../../middleware/rate-limit.js";
import { currentUserId } from "../../middleware/session.js";
import { createAlertRule, deleteAlertRule, listAlertRules, testAlertRule, updateAlertRule } from "./alerts.service.js";

/** Mounted at /api/projects/:projectId/alerts, behind login. */
export const alertRoutes = Router({ mergeParams: true });

type ProjectParams = { projectId: string };
type RuleParams = ProjectParams & { ruleId: string };

alertRoutes.get<ProjectParams>("/", async (req, res) => {
  res.json(await listAlertRules(currentUserId(req), req.params.projectId));
});

alertRoutes.post<ProjectParams>("/", async (req, res) => {
  const input = createAlertRuleSchema.parse(req.body);
  res.status(201).json(await createAlertRule(currentUserId(req), req.params.projectId, input));
});

alertRoutes.patch<RuleParams>("/:ruleId", async (req, res) => {
  const input = updateAlertRuleSchema.parse(req.body);
  res.json(await updateAlertRule(currentUserId(req), req.params.projectId, req.params.ruleId, input));
});

alertRoutes.delete<RuleParams>("/:ruleId", async (req, res) => {
  await deleteAlertRule(currentUserId(req), req.params.projectId, req.params.ruleId);
  res.status(204).end();
});

// Limited, because each call makes this server send a request to an address that the user chose.
const testLimit = rateLimit({ name: "alert-test", limit: 10, windowSeconds: 60, key: currentUserId });

alertRoutes.post<RuleParams>("/:ruleId/test", testLimit, async (req, res) => {
  res.json(await testAlertRule(currentUserId(req), req.params.projectId, req.params.ruleId));
});
