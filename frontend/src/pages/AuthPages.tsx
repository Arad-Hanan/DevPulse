import { useLogin, useRegister } from "../api/queries.js";
import { AuthForm } from "../features/auth/AuthForm.js";

export const LoginPage = () => <AuthForm title="Log in" submitLabel="Log in" isNew={false} mutation={useLogin()} />;

export const RegisterPage = () => (
  <AuthForm title="Create an account" submitLabel="Create account" isNew mutation={useRegister()} />
);
