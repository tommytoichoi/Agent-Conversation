/** The roster: the overview agent, the roles the admin manages, and the projects they work in. */
import { execFileSync } from "node:child_process";
import { DEFAULT_ROLES } from "./prompts.ts";
import { discoverProjects, type ProjectInfo } from "./projects.ts";
import { backupData, listRooms, loadConfig, moveMessages, saveConfig, setRooms } from "./store.ts";
import { PERMS, type Agent, type Config, type Perm, type Project, type Room } from "./types.ts";
import { colorFor, slugify } from "./util.ts";

export const OVERVIEW_ID = "overview";
/** The agent every project room starts with: it reports progress. */
export const REPORTER_ID = "r_tiendo";

/** Keeps the known permissions, in a fixed order. Changing a file needs opening it, so "edit" brings "read". */
export function cleanPerms(value: unknown): Perm[] {
  const set = new Set(Array.isArray(value) ? value.filter((perm): perm is Perm => PERMS.includes(perm as Perm)) : []);
  if (set.has("edit")) set.add("read");
  return PERMS.filter((perm) => set.has(perm));
}

const defaultRoles = (): Agent[] => DEFAULT_ROLES.map((role) => ({ ...role, kind: "role" as const, handle: "", color: colorFor(role.id) }));

function defaultConfig(): Config {
  let userName = "Admin";
  try {
    userName = execFileSync("git", ["config", "--global", "user.name"], { encoding: "utf8", windowsHide: true }).trim() || userName;
  } catch {
    // No git, or no name set.
  }
  return { version: 2, userName, roles: defaultRoles(), overrides: {}, projects: {} };
}

/**
 * Version 1 had one agent per project and a single access level per agent. Version 2 makes
 * each project a room that agents are added to, and splits access into separate permissions.
 * Everything is copied aside first.
 */
function migrate(config: Config): void {
  if (config.version === 2) return;
  const backup = backupData("backup-truoc-v2");
  const fromAccess: Record<string, Perm[]> = { none: [], read: ["read", "search"], edit: ["read", "search", "edit"] };
  for (const role of config.roles as Array<Agent & { access?: string }>) {
    role.perms = cleanPerms(role.perms ?? fromAccess[role.access ?? "read"] ?? fromAccess.read);
    delete role.access;
  }
  if (!config.roles.some((role) => role.id === REPORTER_ID)) config.roles.unshift(defaultRoles().find((role) => role.id === REPORTER_ID)!);

  // What used to be set on a project's agent now belongs to the project.
  const overrides = config.overrides as Record<string, { name?: string; persona?: string; model?: string; hidden?: boolean }>;
  for (const [id, old] of Object.entries(overrides)) {
    if (id === OVERVIEW_ID) {
      config.overrides[id] = { name: old.name, persona: old.persona, model: old.model };
      continue;
    }
    const settings = (config.projects[id] ??= {});
    if (old.name) settings.name = old.name;
    if (old.persona) settings.note = old.persona;
    if (old.hidden !== undefined) settings.hidden = old.hidden;
    delete config.overrides[id];
  }

  const isProject = (id: string): boolean => id.startsWith("p_");
  const reporterSpeaks = (message: { author: string }) => (isProject(message.author) ? { author: REPORTER_ID } : {});
  const rooms: Room[] = [];
  for (const room of listRooms()) {
    const projectIds = room.memberIds.filter(isProject);
    if (!projectIds.length) {
      rooms.push(room);
    } else if (room.kind === "dm") {
      // A direct chat with a project's agent becomes that project's room, with the reporter in it.
      const projectId = projectIds[0]!;
      moveMessages(room.id, projectId, (message) => ({ ...message, ...reporterSpeaks(message) }));
      rooms.push({ ...room, id: projectId, kind: "project", memberIds: [REPORTER_ID], projectIds: [projectId] });
    } else {
      const members = room.memberIds.filter((id) => !isProject(id));
      if (!members.includes(REPORTER_ID)) members.unshift(REPORTER_ID);
      moveMessages(room.id, room.id, (message) => ({ ...message, ...reporterSpeaks(message) }));
      rooms.push({ ...room, memberIds: members, projectIds });
    }
  }
  setRooms(rooms);
  config.version = 2;
  saveConfig();
  console.log(`Đã chuyển dữ liệu sang cấu trúc mới (project là phòng chat, quyền theo từng ô).${backup ? ` Bản cũ nằm ở ${backup}` : ""}`);
}

let checked = false;

export function getConfig(): Config {
  const config = loadConfig(defaultConfig);
  if (!checked) {
    checked = true;
    migrate(config);
  }
  return config;
}

export function listAgents(): Agent[] {
  const config = getConfig();
  const own = config.overrides[OVERVIEW_ID] ?? {};
  const agents: Agent[] = [
    {
      id: OVERVIEW_ID,
      kind: "overview",
      name: own.name?.trim() || "Tổng Quản",
      handle: own.name?.trim() ? slugify(own.name) : "tongquan",
      tagline: "Nắm tiến độ tất cả project",
      color: "#0ea5e9",
      persona: own.persona,
      model: own.model,
      // It works from a status snapshot of every project and never touches files.
      perms: [],
    },
    ...config.roles.map((role): Agent => ({ ...role, kind: "role", handle: slugify(role.name), perms: cleanPerms(role.perms) })),
  ];
  // Handles must be unique. Assign in an order that doesn't change, so they stay put.
  const used = new Set<string>();
  for (const agent of [...agents].sort((a, b) => a.id.localeCompare(b.id))) {
    let handle = agent.handle || "agent";
    for (let n = 2; used.has(handle); n++) handle = `${agent.handle}-${n}`;
    agent.handle = handle;
    used.add(handle);
  }
  return agents;
}

export const getAgent = (id: string): Agent | undefined => listAgents().find((agent) => agent.id === id);

export function listProjects(rescan = false): Project[] {
  const settings = getConfig().projects;
  return discoverProjects(rescan).map((info) => {
    const own = settings[info.id] ?? {};
    return {
      id: info.id,
      name: own.name?.trim() || info.name,
      projectPath: info.projectPath,
      lastActivity: info.lastActivity,
      automated: info.automated,
      missing: info.missing,
      // Folders only scripts ever ran in are noise until the admin says otherwise.
      hidden: own.hidden ?? info.automated,
      note: own.note ?? "",
      exceptions: own.exceptions ?? {},
    };
  });
}

export const getProject = (id: string): Project | undefined => listProjects().find((project) => project.id === id);

/** The discovered folder behind a project, with its session files. */
export const getProjectInfo = (id: string): ProjectInfo | undefined => discoverProjects().find((project) => project.id === id);

/** What an agent may do in one project: its defaults, adjusted by that project's exception for it. */
export function permsIn(agent: Agent, project: Project): Perm[] {
  const exception = project.exceptions[agent.id];
  if (!exception) return agent.perms;
  const removed = new Set<Perm>(exception.remove);
  // Without opening files there is no changing them.
  if (removed.has("read")) removed.add("edit");
  return cleanPerms([...agent.perms.filter((perm) => !removed.has(perm)), ...exception.add]);
}
