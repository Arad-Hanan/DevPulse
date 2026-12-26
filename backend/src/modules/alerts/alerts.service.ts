import { randomBytes, randomUUID } from "node:crypto";
import type { AlertRule, createAlertRuleSchema, updateAlertRuleSchema } from "@devpulse/shared";
import { z } from "zod";
import type { AlertRule as AlertRuleRow } from "../../generated/prisma/client.js";
import { HttpError, notFound } from "../../lib/http-error.js";
import { prisma } from "../../lib/prisma.js";
import { getOwnedProject } from "../projects/projects.service.js";
import { alertBody } from "./message.js";
import { sendWebhook } from "./webhook.js";

const MAX_RULES = 10;
export const TURNED_OFF = "The alert was turned off";

function checkReasons({ onNew, onReturned }: Pick<AlertRuleRow, "onNew" | "onReturned">) {
  if (!onNew && !onReturned) throw new HttpError(400, "invalid_request", "Choose at least one reason for the alert");
}

async function toAlertRule(row: AlertRuleRow): Promise<AlertRule> {
  const last = await prisma.alertDelivery.findFirst({
    where: { ruleId: row.id },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return {
    id: row.id,
    url: row.url,
    secret: row.secret,
    onNew: row.onNew,
    onReturned: row.onReturned,
    enabled: row.enabled,
    createdAt: row.createdAt.toISOString(),
    lastDelivery: last && {
      reason: last.reason,
      status: last.status,
      error: last.lastError,
      createdAt: last.createdAt.toISOString(),
    },
  };
}

/** Someone else's rule looks the same as one that does not exist. */
function ownedRule(ownerId: string, projectId: unknown, ruleId: unknown) {
  const ids = z.object({ projectId: z.uuid(), id: z.uuid() }).safeParse({ projectId, id: ruleId });
  if (!ids.success) throw notFound("Alert");
  return { ...ids.data, project: { ownerId } };
}

export async function listAlertRules(ownerId: string, projectId: unknown): Promise<AlertRule[]> {
  const project = await getOwnedProject(ownerId, projectId);
  const rows = await prisma.alertRule.findMany({ where: { projectId: project.id }, orderBy: { id: "asc" } });
  return Promise.all(rows.map(toAlertRule));
}

export async function createAlertRule(
  ownerId: string,
  projectId: unknown,
  input: z.output<typeof createAlertRuleSchema>,
): Promise<AlertRule> {
  const project = await getOwnedProject(ownerId, projectId);
  checkReasons(input);
  const row = await prisma.$transaction(async (tx) => {
    // Requests for one project take turns here, so together they cannot pass the limit.
    const locked = await tx.$queryRaw<unknown[]>`
      SELECT 1 FROM "Project" WHERE id = ${project.id}::uuid FOR NO KEY UPDATE`;
    if (locked.length === 0) throw notFound("Project");
    if ((await tx.alertRule.count({ where: { projectId: project.id } })) >= MAX_RULES) {
      throw new HttpError(409, "too_many_alerts", `A project can have up to ${MAX_RULES} alerts`);
    }
    return tx.alertRule.create({
      data: { ...input, projectId: project.id, secret: randomBytes(32).toString("base64url") },
    });
  });
  return toAlertRule(row);
}

export async function updateAlertRule(
  ownerId: string,
  projectId: unknown,
  ruleId: unknown,
  input: z.output<typeof updateAlertRuleSchema>,
): Promise<AlertRule> {
  const where = ownedRule(ownerId, projectId, ruleId);
  const row = await prisma.$transaction(async (tx) => {
    // Written first and checked after, so that two updates at once cannot turn off one reason each.
    const [updated] = await tx.alertRule.updateManyAndReturn({ where, data: input });
    if (!updated) throw notFound("Alert");
    checkReasons(updated);
    if (!updated.enabled) {
      // Otherwise old alerts would arrive when the rule is turned on again.
      await tx.alertDelivery.updateMany({
        where: { ruleId: updated.id, status: "PENDING" },
        data: { status: "FAILED", lastError: TURNED_OFF },
      });
    }
    return updated;
  });
  return toAlertRule(row);
}

export async function deleteAlertRule(ownerId: string, projectId: unknown, ruleId: unknown): Promise<void> {
  const { count } = await prisma.alertRule.deleteMany({ where: ownedRule(ownerId, projectId, ruleId) });
  if (count === 0) throw notFound("Alert");
}

/** Works for a disabled rule too, so that it can be tried before it is turned on. */
export async function testAlertRule(ownerId: string, projectId: unknown, ruleId: unknown) {
  const rule = await prisma.alertRule.findFirst({
    where: ownedRule(ownerId, projectId, ruleId),
    include: { project: { select: { id: true, name: true } } },
  });
  if (!rule) throw notFound("Alert");
  const deliveryId = randomUUID();
  const body = alertBody({ deliveryId, reason: rule.onNew ? "NEW" : "RETURNED", project: rule.project, issue: null });
  const failure = await sendWebhook({ url: rule.url, secret: rule.secret, deliveryId, body });
  return { ok: !failure, error: failure?.message ?? null };
}
