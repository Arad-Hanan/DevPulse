import { useEffect, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { useLogout, useMe } from "../api/queries.js";

interface PageProps {
  title: string;
  /** Shown above the title. */
  back?: { to: string; label: string };
  actions?: ReactNode;
  children: ReactNode;
}

export function Page({ title, back, actions, children }: PageProps) {
  const { data: user } = useMe();
  const logout = useLogout();
  const navigate = useNavigate();

  useEffect(() => {
    document.title = `${title} | DevPulse`;
  }, [title]);

  return (
    <>
      <header className="topbar">
        <Link to="/projects" className="brand">
          DevPulse
        </Link>
        <span className="topbar-user">{user?.email}</span>
        <button
          type="button"
          className="quiet"
          disabled={logout.isPending}
          onClick={() => logout.mutate(undefined, { onSuccess: () => navigate("/login") })}
        >
          Log out
        </button>
      </header>
      <main>
        {logout.isError && <ErrorNotice />}
        {back && (
          <Link to={back.to} className="back">
            ← {back.label}
          </Link>
        )}
        <div className="heading">
          <h1>{title}</h1>
          {actions}
        </div>
        {children}
      </main>
    </>
  );
}

const ErrorNotice = () => (
  <p className="error" role="alert">
    Could not log out. Try again.
  </p>
);
