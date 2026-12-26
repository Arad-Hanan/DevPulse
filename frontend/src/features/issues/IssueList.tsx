import type { Issue } from "@devpulse/shared";
import { Link } from "react-router";
import { Time } from "../../components/Time.js";
import { STATUS_LABELS } from "./status.js";

export const IssueList = ({ issues, showStatus }: { issues: Issue[]; showStatus: boolean }) => (
  <table className="issues">
    <thead>
      <tr>
        <th scope="col">Issue</th>
        {showStatus && <th scope="col">Status</th>}
        <th scope="col" className="number">
          Events
        </th>
        <th scope="col">Last seen</th>
      </tr>
    </thead>
    <tbody>
      {issues.map((issue) => (
        <tr key={issue.id}>
          <td className="issue-title">
            <Link to={`/projects/${issue.projectId}/issues/${issue.id}`}>{issue.title}</Link>
          </td>
          {showStatus && <td>{STATUS_LABELS[issue.status]}</td>}
          <td className="number">{issue.count.toLocaleString("en")}</td>
          <td className="when">
            <Time value={issue.lastSeen} />
          </td>
        </tr>
      ))}
    </tbody>
  </table>
);
