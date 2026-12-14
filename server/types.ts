/** "overview" is the one built-in agent that looks across every project; every other agent is a role the admin manages. */
export type AgentKind = "role" | "overview";

/**
 * One thing an agent may do in a project.
 *
 * read: open files. search: find files and text. progress: receive the project's git state
 * and recent Claude Code session log each turn. edit: change and create files, and only on
 * turns where the admin addresses the agent directly. Nothing here runs commands.
 */
export type Perm = "read" | "search" | "progress" | "edit";

export const PERMS: readonly Perm[] = ["read", "search", "progress", "edit"];

export interface Agent {
  id: string;
  kind: AgentKind;
  name: string;
  /** Used for @mentions: lowercase letters, digits and dashes. */
  handle: string;
  tagline: string;
  color: string;
  /** Who the agent is and how it argues. */
  persona?: string;
  /** Claude Code model id or alias. Empty means the app-wide default model. */
  model?: string;
  hidden?: boolean;
  /** What the agent may do in any project it is added to, before that project's exceptions. */
  perms: Perm[];
}

/** The admin's changes to the overview agent, which is not stored as a role. */
export interface AgentOverride {
  name?: string;
  persona?: string;
  model?: string;
}

/** How one agent's permissions differ in one project from its defaults. */
export interface PermException {
  add: Perm[];
  remove: Perm[];
}

export interface ProjectSettings {
  name?: string;
  hidden?: boolean;
  /** What agents should know about the project that its log and code don't say. */
  note?: string;
  /** Keyed by agent id. */
  exceptions?: Record<string, PermException>;
}

/** A folder Claude Code has been used in. It is a place agents work in, not an agent itself. */
export interface Project {
  id: string;
  name: string;
  projectPath: string;
  lastActivity: number;
  /** Every recent session was started by a script, not by a person. */
  automated: boolean;
  missing: boolean;
  hidden: boolean;
  note: string;
  exceptions: Record<string, PermException>;
}

export interface Room {
  /** A project's room has the project's id; a direct chat is "dm_" + agent id; a group is "g_" + random. */
  id: string;
  kind: "dm" | "group" | "project";
  name: string;
  memberIds: string[];
  /** Turns each member takes per admin message when the whole room discusses. */
  rounds: number;
  createdAt: number;
  /** Projects whose files the members can reach: the one project of a project room, or the ones a group was given. */
  projectIds?: string[];
}

export interface Message {
  id: string;
  roomId: string;
  /** "user" or an agent id. */
  author: string;
  text: string;
  at: number;
  round?: number;
  rounds?: number;
  kind?: "summary";
  costUsd?: number;
  durationMs?: number;
  /** The model that wrote this reply, as Claude Code reported it. */
  model?: string;
  error?: string;
  stopped?: boolean;
  /** Files the agent changed during this turn. */
  editedFiles?: string[];
}

export type TurnMode = "reply" | "debate" | "mention" | "conclude";

export interface TurnSpec {
  agentId: string;
  mode: TurnMode;
  round: number;
  rounds: number;
}

export interface Config {
  /** Shape of the stored data. 2 = projects are rooms, permissions are per capability. */
  version?: number;
  userName: string;
  /** Model for agents that have none of their own. Empty means whatever Claude Code defaults to. */
  defaultModel?: string;
  roles: Agent[];
  overrides: Record<string, AgentOverride>;
  projects: Record<string, ProjectSettings>;
}
