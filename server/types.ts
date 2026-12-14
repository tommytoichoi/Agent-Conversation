export type AgentKind = "project" | "role" | "overview";

/**
 * What an agent may do with project files. "edit" adds changing files, and only on turns
 * where the admin addresses the agent directly. No level runs commands.
 */
export type Access = "none" | "read" | "edit";

export const ACCESS_LEVELS: readonly Access[] = ["none", "read", "edit"];

export interface Agent {
  id: string;
  kind: AgentKind;
  name: string;
  /** Used for @mentions: lowercase letters, digits and dashes. */
  handle: string;
  tagline: string;
  color: string;
  /** Role agents: who they are. Project agents: extra notes from the admin. */
  persona?: string;
  /** Claude Code model id or alias. Empty means the app-wide default model. */
  model?: string;
  hidden?: boolean;
  /** A project agent's access is to its own project; a role agent's is to the projects that have an agent in the same room. */
  access?: Access;
  /** Project agents only. */
  projectPath?: string;
  sessionDir?: string;
  lastActivity?: number;
  /** Every recent session was started by a script, not by a person. */
  automated?: boolean;
  missing?: boolean;
}

export interface AgentOverride {
  name?: string;
  persona?: string;
  model?: string;
  hidden?: boolean;
  access?: Access;
}

export interface Room {
  id: string;
  kind: "dm" | "group";
  name: string;
  memberIds: string[];
  /** Turns each member takes per admin message in a group. */
  rounds: number;
  createdAt: number;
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
  userName: string;
  /** Model for agents that have none of their own. Empty means whatever Claude Code defaults to. */
  defaultModel?: string;
  roles: Agent[];
  overrides: Record<string, AgentOverride>;
}
