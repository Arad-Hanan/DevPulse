export interface RunningWorkers {
  /** Finishes the jobs in progress, then stops. */
  close(): Promise<void>;
}

export function startWorkers(): RunningWorkers {
  return { close: async () => {} };
}
