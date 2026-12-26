import { useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { keys } from "../api/queries.js";
import { connectLive } from "../lib/live-connection.js";

const STATS_INTERVAL_MS = 5_000;

/** Loads fresh data without cancelling a request in progress. On a slow connection, cancelling would mean never finishing. */
async function reload(client: QueryClient, queryKey: QueryKey): Promise<void> {
  // A request already under way may have missed the change, so wait for it and then load again.
  if (client.isFetching({ queryKey }) > 0) await client.refetchQueries({ queryKey, type: "active" }, { cancelRefetch: false });
  await client.invalidateQueries({ queryKey }, { cancelRefetch: false });
}

/**
 * Reloads a project's issues and events when they change. Returns whether the connection is open.
 * `gone` ends it when the project was deleted, because the connection would be refused again and again.
 */
export function useLiveUpdates(projectId: string, gone: boolean): boolean {
  const client = useQueryClient();
  const [connected, setConnected] = useState(true);

  useEffect(
    () => {
      if (gone) return;
      return connectLive(projectId, {
        onConnected: setConnected,
        onChanges: (issueIds) => {
          // Counting is heavier than listing, so charts follow at a slower pace.
          for (const id of [projectId, ...issueIds]) {
            void client.invalidateQueries({
              queryKey: keys.stats(id),
              predicate: (query) => Date.now() - query.state.dataUpdatedAt > STATS_INTERVAL_MS,
            }, { cancelRefetch: false });
          }
          return Promise.all(
            [keys.issues(projectId), ...issueIds.flatMap((id) => [keys.issue(id), keys.events(id)])].map((key) =>
              reload(client, key),
            ),
          );
        },
        onGap: () => {
          for (const queryKey of [keys.project(projectId), ["issues"], ["environments"], ["issue"], ["events"], ["stats"]]) void client.invalidateQueries({ queryKey });
        },
      });
    },
    [client, projectId, gone],
  );
  return connected;
}
