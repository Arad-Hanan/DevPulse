export type HealthChecks = Record<string, () => Promise<unknown>>;

export interface HealthReport {
  status: "ok" | "error";
  checks: Record<string, "ok" | "error">;
}

export async function runHealthChecks(checks: HealthChecks, timeoutMs = 2_000): Promise<HealthReport> {
  const entries = await Promise.all(
    Object.entries(checks).map(async ([name, check]) => {
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          check(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("Health check timed out")), timeoutMs);
          }),
        ]);
        return [name, "ok"] as const;
      } catch {
        return [name, "error"] as const;
      } finally {
        clearTimeout(timer);
      }
    }),
  );

  return {
    status: entries.every(([, result]) => result === "ok") ? "ok" : "error",
    checks: Object.fromEntries(entries),
  };
}
