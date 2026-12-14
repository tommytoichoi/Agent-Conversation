/** The agent roster: one per discovered project, the roles the admin defined, and the overview agent. */
import { execFileSync } from "node:child_process";
import { DEFAULT_ROLES } from "./prompts.ts";
import { discoverProjects, type ProjectInfo } from "./projects.ts";
import { loadConfig } from "./store.ts";
import type { Agent, Config } from "./types.ts";
import { colorFor, slugify } from "./util.ts";

export const OVERVIEW_ID = "overview";

function defaultConfig(): Config {
  let userName = "Admin";
  try {
    userName = execFileSync("git", ["config", "--global", "user.name"], { encoding: "utf8", windowsHide: true }).trim() || userName;
  } catch {
    // No git, or no name set.
  }
  return {
    userName,
    roles: DEFAULT_ROLES.map((role) => ({ ...role, kind: "role" as const, color: colorFor(role.id) })),
    overrides: {},
  };
}

export const getConfig = (): Config => loadConfig(defaultConfig);

export function listAgents(rescan = false): Agent[] {
  const config = getConfig();
  const agents: Agent[] = [
    { id: OVERVIEW_ID, kind: "overview", name: "Tổng Quản", handle: "tongquan", tagline: "Nắm tiến độ tất cả project", color: "#0ea5e9" },
    // Roles read by default: a reviewer that cannot see the code can only speak in generalities.
    ...config.roles.map((role) => ({ ...role, kind: "role" as const, handle: slugify(role.name), access: role.access ?? ("read" as const) })),
    ...discoverProjects(rescan).map(
      (project): Agent => ({
        id: project.id,
        kind: "project",
        name: project.name,
        handle: slugify(project.name),
        tagline: project.projectPath,
        color: colorFor(project.id),
        access: "read",
        projectPath: project.projectPath,
        sessionDir: project.sessionDir,
        lastActivity: project.lastActivity,
        automated: project.automated,
        missing: project.missing,
        // Folders only scripts ever ran in are noise until the admin says otherwise.
        hidden: project.automated,
      }),
    ),
  ];
  for (const agent of agents) {
    if (agent.kind === "role") continue;
    const override = config.overrides[agent.id];
    if (!override) continue;
    if (override.name?.trim()) {
      agent.name = override.name.trim();
      agent.handle = slugify(agent.name);
    }
    if (override.persona !== undefined) agent.persona = override.persona;
    if (override.model !== undefined) agent.model = override.model;
    if (override.hidden !== undefined) agent.hidden = override.hidden;
    // The overview agent works from its status snapshot only.
    if (override.access && agent.kind === "project") agent.access = override.access;
  }
  // Handles must be unique. Assign in an order that doesn't depend on recent activity, so they stay put.
  const used = new Set<string>();
  const stable = [...agents].sort((a, b) => Number(a.kind === "project") - Number(b.kind === "project") || a.id.localeCompare(b.id));
  for (const agent of stable) {
    let handle = agent.handle;
    for (let n = 2; used.has(handle); n++) handle = `${agent.handle}-${n}`;
    agent.handle = handle;
    used.add(handle);
  }
  return agents;
}

export const getAgent = (id: string): Agent | undefined => listAgents().find((agent) => agent.id === id);

export const getProject = (id: string): ProjectInfo | undefined => discoverProjects().find((project) => project.id === id);
