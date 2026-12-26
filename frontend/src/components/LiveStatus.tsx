export const LiveStatus = ({ connected }: { connected: boolean }) => (
  <p className="live" role="status" data-connected={connected}>
    {connected ? "Live" : "Reconnecting…"}
  </p>
);
