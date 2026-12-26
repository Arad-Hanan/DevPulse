import type { Project } from "@devpulse/shared";
import { SourceMapSettings } from "../source-maps/SourceMapSettings.js";
import { AllowedWebsites } from "./AllowedWebsites.js";
import { DeleteProject } from "./DeleteProject.js";
import "./projects.css";
import { RenameProject } from "./RenameProject.js";
import { ReplaceKey } from "./ReplaceKey.js";

/** Name, allowed websites, API key, source maps and deletion, as sections of the settings page. */
export const ProjectSettings = ({ project }: { project: Project }) => (
  <div className="project-settings">
    <RenameProject project={project} />
    <AllowedWebsites project={project} />
    <ReplaceKey project={project} />
    <SourceMapSettings projectId={project.id} />
    <DeleteProject project={project} />
  </div>
);
