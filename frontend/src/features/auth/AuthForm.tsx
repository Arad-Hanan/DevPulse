import type { UseMutationResult } from "@tanstack/react-query";
import type { User } from "@devpulse/shared";
import { useEffect } from "react";
import { Link } from "react-router";
import { ErrorMessage } from "../../components/ErrorMessage.js";

interface AuthFormProps {
  title: string;
  submitLabel: string;
  isNew: boolean;
  mutation: UseMutationResult<User, Error, { email: string; password: string }>;
}

export function AuthForm({ title, submitLabel, isNew, mutation }: AuthFormProps) {
  useEffect(() => {
    document.title = `${title} | DevPulse`;
  }, [title]);

  return (
    <main className="auth">
      <p className="brand">DevPulse</p>
      <h1>{title}</h1>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          mutation.mutate({ email: String(form.get("email")), password: String(form.get("password")) });
        }}
      >
        <label>
          Email
          <input name="email" type="email" autoComplete="email" required maxLength={254} />
        </label>
        <label>
          Password
          <input
            name="password"
            type="password"
            autoComplete={isNew ? "new-password" : "current-password"}
            required
            minLength={isNew ? 8 : undefined}
            maxLength={200}
            aria-describedby={isNew ? "password-hint" : undefined}
          />
        </label>
        {isNew && (
          <p id="password-hint" className="hint">
            At least 8 characters
          </p>
        )}
        {mutation.isError && <ErrorMessage error={mutation.error} />}
        <button type="submit" className="primary" disabled={mutation.isPending}>
          {submitLabel}
        </button>
      </form>
      <p>
        {isNew ? "Already have an account? " : "No account yet? "}
        <Link to={isNew ? "/login" : "/register"}>{isNew ? "Log in" : "Create one"}</Link>
      </p>
    </main>
  );
}
