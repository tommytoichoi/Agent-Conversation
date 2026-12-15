/** "overview" is the one built-in agent that looks across every project; every other agent is a role the admin manages. */
export type AgentKind = "role" | "overview";

/**
 * One thing an agent may do in a project.
 *
 * read: open files. search: find files and text. progress: receive the project's git state
 * and recent Claude Code session log each turn. edit: change and create files, and only on
 * turns where the admin addresses the agent directly.
 *
 * commit, push, revert: ask the app to run that one git command, again only when addressed
 * directly. The agent never runs anything itself: the app builds and runs the command, and a
 * push waits for the admin to confirm it.
 */
export type Perm = "read" | "search" | "progress" | "edit" | "commit" | "push" | "revert";

export const PERMS: readonly Perm[] = ["read", "search", "progress", "edit", "commit", "push", "revert"];

/** The permissions that are a git command the app runs on the agent's request. */
export const GIT_PERMS: readonly Perm[] = ["commit", "push", "revert"];

/** A git command an agent asked for at the end of a message, and what became of it. */
export interface GitAction {
  id: string;
  do: "commit" | "push" | "revert";
  projectId: string;
  /**
   * done: it ran. failed: git refused. waiting: a push the admin has not confirmed yet.
   * declined: the admin said no. skipped: not run (no right to it, or an earlier command failed).
   */
  status: "done" | "failed" | "waiting" | "declined" | "skipped";
  /** One line for the admin: what will run, or what happened. */
  summary: string;
  /** What git printed, the commits a push would send, or why the command was not run. */
  detail?: string;
  /** For a waiting push: the commit the branch was at when it was asked for. */
  head?: string;
}

/** Where a piece of passed-on work came from: the overview agent's message that asked for it. */
export interface HandoffRef {
  roomId: string;
  messageId: string;
  id: string;
}

/**
 * Work the overview agent passed to another agent, because the admin asked it to.
 * The app posts the request in a room that agent sits in, and the agent answers it there
 * as if the admin had addressed it directly. The agent that answers cannot pass work on.
 */
export interface Handoff {
  id: string;
  /** The agent it went to. Empty when the request named nobody the app knows. */
  agentId: string;
  /** The room it was posted in. */
  roomId?: string;
  /**
   * sent: posted, no answer yet. answered: the agent's reply is in. failed: the turn broke,
   * or never ran. skipped: not passed on (unknown agent, agent not in that room, and so on).
   */
  status: "sent" | "answered" | "failed" | "skipped";
  /** One line for the admin: who got it and where, or what happened. */
  summary: string;
  /** The request that was passed on. */
  text?: string;
  /** Why it was not passed on. */
  detail?: string;
  /** The agent's answer, copied here so the admin sees it without changing rooms. */
  reply?: { messageId: string; text: string; editedFiles?: string[]; actions?: GitAction[]; error?: string };
}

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
  /** Git commands the agent asked the app to run with this message. */
  actions?: GitAction[];
  /** Work the overview agent passed to other agents with this message. */
  handoffs?: Handoff[];
  /** On a message authored "user": the agent that passed it on for the admin. */
  via?: string;
  /** On an agent's reply to passed-on work: where the request came from. */
  handoffOf?: HandoffRef;
}

export type TurnMode = "reply" | "debate" | "mention" | "conclude";

export interface TurnSpec {
  agentId: string;
  mode: TurnMode;
  round: number;
  rounds: number;
  /** This turn answers work that was passed on; the outcome is reported back there. */
  handoff?: HandoffRef;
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
