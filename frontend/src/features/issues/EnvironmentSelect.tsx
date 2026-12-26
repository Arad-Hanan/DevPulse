import { useEnvironments } from "../../api/queries.js";
import "./issues.css";

interface EnvironmentSelectProps {
  projectId: string;
  /** Empty means all. */
  value: string;
  onChange: (value: string) => void;
}

export function EnvironmentSelect({ projectId, value, onChange }: EnvironmentSelectProps) {
  const names = useEnvironments(projectId).data ?? [];
  if (names.length === 0) return null;
  return (
    <select
      className="environment"
      aria-label="Filter issues by environment"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">All environments</option>
      {/* The address can name any environment. */}
      {value && !names.includes(value) && <option value={value}>{value}</option>}
      {names.map((name) => (
        <option key={name} value={name}>{name}</option>
      ))}
    </select>
  );
}
