import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { keys } from "../api/queries.js";
import { connectLive } from "../lib/live-connection.js";

/** Reloads a project's issues and events when they change. Returns whether the connection is open. */
export function useLiveUpdates(projectId: string): boolean {
  const client = useQueryClient();
  const [connected, setConnected] = useState(true);

  useEffect(
    () =>
      connectLive(projectId, {
        onConnected: setConnected,
        onChanges: (issueIds) => {
          void client.invalidateQueries({ queryKey: keys.issues(projectId) });
          for (const id of issueIds) {
            void client.invalidateQueries({ queryKey: keys.issue(id) });
            void client.invalidateQueries({ queryKey: keys.events(id) });
          }
        },
        onGap: () => {
          for (const queryKey of [["issues"], ["issue"], ["events"]]) void client.invalidateQueries({ queryKey });
        },
      }),
    [client, projectId],
  );
  return connected;
}
