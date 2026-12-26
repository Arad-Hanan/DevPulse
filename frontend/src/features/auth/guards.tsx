import { Navigate, Outlet } from "react-router";
import { useMe } from "../../api/queries.js";
import { ErrorMessage } from "../../components/ErrorMessage.js";

function Guard({ allow, redirectTo }: { allow: "user" | "guest"; redirectTo: string }) {
  const me = useMe();
  if (me.isPending) return <p className="loading">Loading…</p>;
  if (me.isError) {
    return (
      <main>
        <ErrorMessage error={me.error} onRetry={() => me.refetch()} />
      </main>
    );
  }
  return (me.data ? "user" : "guest") === allow ? <Outlet /> : <Navigate to={redirectTo} replace />;
}

export const RequireUser = () => <Guard allow="user" redirectTo="/login" />;
export const RequireGuest = () => <Guard allow="guest" redirectTo="/projects" />;
