/**
 * Decides who speaks in a room and runs their turns one after another.
 *
 * Agents only ever speak because the admin did something: sent a message, asked for
 * another round, or asked for a wrap-up. Every plan is a fixed list of turns, so a
 * room always comes to rest on its own.
 */
import { EventEmitter } from "node:events";
import path from "node:path";
import { getAgent, getConfig, getProjectInfo, listAgents, listProjects, permsIn } from "./agents.ts";
import { runClaudeTurn } from "./claude.ts";
import { overviewSnapshot, projectSnapshot } from "./projects.ts";
import { type Scope, systemPrompt, turnPrompt } from "./prompts.ts";
import { appendMessage, getRoom, listMessages, SANDBOX_DIR } from "./store.ts";
import type { Agent, Message, Perm, Project, Room, TurnSpec } from "./types.ts";
import { newId } from "./util.ts";

export const MAX_ROUNDS = 5;

export const bus = new EventEmitter();
bus.setMaxListeners(0);

export interface LiveTurn {
  roomId: string;
  messageId: string;
  agentId: string;
  round: number;
  rounds: number;
  text: string;
  activity: string;
}

interface RoomRun {
  /** Turns still to take for the current plan. */
  queue: TurnSpec[];
  /** A newer plan that replaces the queue once the current speaker finishes. */
  next?: TurnSpec[];
  abort?: AbortController;
  live?: LiveTurn;
  draining: boolean;
}

const runs = new Map<string, RoomRun>();

const runOf = (roomId: string): RoomRun => {
  let run = runs.get(roomId);
  if (!run) runs.set(roomId, (run = { queue: [], draining: false }));
  return run;
};

export const isRunning = (roomId: string): boolean => Boolean(runs.get(roomId)?.draining);
export const liveTurns = (): LiveTurn[] => [...runs.values()].flatMap((run) => (run.live ? [run.live] : []));

const emit = (type: string, payload: Record<string, unknown>): void => void bus.emit("event", { type, ...payload });

function membersOf(room: Room): Agent[] {
  const byId = new Map(listAgents().map((agent) => [agent.id, agent]));
  return room.memberIds.flatMap((id) => byId.get(id) ?? []);
}

/** Members the admin named with @handle, in the order they were named. @all names everyone. */
function mentioned(text: string, members: Agent[]): Agent[] {
  const found: Agent[] = [];
  for (const match of text.matchAll(/@([\p{L}\p{N}-]+)/gu)) {
    const handle = match[1]!.toLowerCase().replace(/-+$/, "");
    if (handle === "all" || handle === "everyone" || handle === "tatca") return members;
    const agent = members.find((member) => member.handle === handle);
    if (agent && !found.includes(agent)) found.push(agent);
  }
  return found;
}

/** The projects attached to a room, in the order they were attached. */
function projectsOf(room: Room): Project[] {
  const byId = new Map(listProjects().map((project) => [project.id, project]));
  return (room.projectIds ?? []).flatMap((id) => byId.get(id) ?? []);
}

function debatePlan(room: Room, members: Agent[], rounds: number): TurnSpec[] {
  // Agents that bring facts (a project's status, the overview) go first, so the others have something to argue about.
  const projects = projectsOf(room);
  const informed = (member: Agent): boolean => member.kind === "overview" || projects.some((project) => permsIn(member, project).includes("progress"));
  const order = [...members.filter(informed), ...members.filter((member) => !informed(member))];
  const plan: TurnSpec[] = [];
  for (let round = 1; round <= rounds; round++) {
    for (const member of order) plan.push({ agentId: member.id, mode: "debate", round, rounds });
  }
  return plan;
}

function start(room: Room, plan: TurnSpec[]): void {
  if (!plan.length) return;
  const run = runOf(room.id);
  if (run.draining) {
    // Let whoever is speaking finish their sentence, then switch to the new plan.
    run.next = plan;
    return;
  }
  run.queue = plan;
  void drain(room.id);
}

export function postUserMessage(room: Room, text: string): Message {
  const message: Message = { id: newId("m"), roomId: room.id, author: "user", text, at: Date.now() };
  appendMessage(message);
  emit("message", { roomId: room.id, message });
  const members = membersOf(room);
  const named = mentioned(text, members);
  if (room.kind !== "dm" && named.length) {
    start(room, named.map((agent) => ({ agentId: agent.id, mode: "mention", round: 1, rounds: 1 })));
  } else if (room.kind === "group") {
    start(room, debatePlan(room, members, room.rounds));
  } else {
    // A direct chat has one member. In a project's room the first member answers; the rest speak when named or when a round is asked for.
    start(room, members.slice(0, 1).map((agent) => ({ agentId: agent.id, mode: "reply", round: 1, rounds: 1 })));
  }
  return message;
}

/** One pass of every member on what has been said so far, without a new admin message. */
export function continueRoom(room: Room, rounds = 1): void {
  start(room, debatePlan(room, membersOf(room), Math.min(Math.max(rounds, 1), MAX_ROUNDS)));
}

export function concludeRoom(room: Room, agentId?: string): string | undefined {
  const agents = listAgents();
  const members = membersOf(room);
  const closer =
    (agentId && agents.find((agent) => agent.id === agentId)) ||
    agents.find((agent) => agent.id === "r_thuky" && !agent.hidden) ||
    members[0];
  if (!closer) return undefined;
  start(room, [{ agentId: closer.id, mode: "conclude", round: 1, rounds: 1 }]);
  return closer.id;
}

export function stopRoom(roomId: string): void {
  const run = runs.get(roomId);
  if (!run) return;
  run.queue = [];
  run.next = undefined;
  run.abort?.abort();
}

async function drain(roomId: string): Promise<void> {
  const run = runOf(roomId);
  run.draining = true;
  emit("run", { roomId, running: true });
  try {
    for (;;) {
      if (run.next) {
        run.queue = run.next;
        run.next = undefined;
      }
      const turn = run.queue.shift();
      if (!turn) break;
      const room = getRoom(roomId);
      if (!room) break;
      await takeTurn(room, turn, run);
    }
  } finally {
    run.draining = false;
    run.live = undefined;
    run.abort = undefined;
    emit("run", { roomId, running: false });
  }
}

async function snapshotFor(agent: Agent, scope: Scope): Promise<string | undefined> {
  if (agent.kind === "overview") {
    const shown = listProjects().filter((project) => !project.hidden);
    return overviewSnapshot(shown.flatMap((project) => {
      const info = getProjectInfo(project.id);
      return info ? [{ ...info, name: project.name }] : [];
    }));
  }
  const snapshots: string[] = [];
  for (const project of scope.progress) {
    const info = getProjectInfo(project.id);
    if (info) snapshots.push(await projectSnapshot({ ...info, name: project.name }));
  }
  return snapshots.length ? snapshots.join("\n\n==========\n\n") : undefined;
}

const FILE_PERMS: Perm[] = ["read", "search", "edit"];

/**
 * What this agent may reach on this turn.
 *
 * Each project attached to the room is checked on its own (the agent's defaults, adjusted by
 * that project's exception). Projects where the agent has no file permission are left out of
 * reach. Tools cannot be limited per folder, so across the projects that remain the agent
 * gets only what it is allowed in every one of them.
 *
 * Changing files counts only when the admin addressed the agent directly: in an open round
 * every member speaks, and they would all be changing files at once.
 */
function scopeFor(agent: Agent, room: Room, turn: TurnSpec): Scope {
  const attached = projectsOf(room);
  if (agent.kind === "overview") return { room: attached, files: [], perms: [], progress: [], editHeld: false };
  const each = attached.map((project) => ({ project, perms: permsIn(agent, project) }));
  const reachable = each.filter(({ project, perms }) => !project.missing && FILE_PERMS.some((perm) => perms.includes(perm)));
  const shared = FILE_PERMS.filter((perm) => reachable.length > 0 && reachable.every(({ perms }) => perms.includes(perm)));
  const direct = turn.mode === "reply" || turn.mode === "mention";
  const editHeld = shared.includes("edit") && !direct;
  return {
    room: attached,
    files: shared.length ? reachable.map(({ project }) => project) : [],
    perms: editHeld ? shared.filter((perm) => perm !== "edit") : shared,
    progress: each.filter(({ perms }) => perms.includes("progress")).map(({ project }) => project),
    editHeld,
  };
}

/** A changed file as the admin would name it: relative to its project, with the project named when several are in reach. */
function displayPath(file: string, projects: Project[]): string {
  for (const project of projects) {
    const relative = path.relative(project.projectPath, file);
    if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
      const shown = relative.split(path.sep).join("/");
      return projects.length > 1 ? `${project.name}: ${shown}` : shown;
    }
  }
  return file;
}

const TOOLS: Record<string, string[]> = { read: ["Read"], search: ["Grep", "Glob"], edit: ["Edit", "Write"] };

async function takeTurn(room: Room, turn: TurnSpec, run: RoomRun): Promise<void> {
  const agent = getAgent(turn.agentId);
  if (!agent) return;
  const messageId = newId("m");
  const live: LiveTurn = { roomId: room.id, messageId, agentId: agent.id, round: turn.round, rounds: turn.rounds, text: "", activity: "Đang chuẩn bị" };
  const abort = new AbortController();
  run.live = live;
  run.abort = abort;
  emit("turn", { live });

  // Text arrives a few characters at a time; send what has accumulated every so often.
  let timer: NodeJS.Timeout | undefined;
  const flush = () => {
    timer = undefined;
    emit("turn", { live });
  };
  const touch = () => {
    timer ??= setTimeout(flush, 60);
  };

  let message: Message;
  try {
    const allAgents = listAgents();
    const members = membersOf(room);
    const { userName, defaultModel } = getConfig();
    const scope = scopeFor(agent, room, turn);
    const dirs = scope.files.map((project) => project.projectPath);
    const result = await runClaudeTurn({
      systemPrompt: systemPrompt(agent, room, members, userName, scope),
      prompt: turnPrompt({
        agent,
        room,
        agents: new Map(allAgents.map((each) => [each.id, each])),
        messages: listMessages(room.id),
        snapshot: await snapshotFor(agent, scope),
        userName,
        turn,
      }),
      cwd: dirs[0] ?? SANDBOX_DIR,
      addDirs: dirs.slice(1),
      tools: scope.perms.flatMap((perm) => TOOLS[perm] ?? []),
      allowEdits: scope.perms.includes("edit"),
      model: agent.model?.trim() || defaultModel?.trim() || undefined,
      signal: abort.signal,
      onText: (text) => {
        live.text = text;
        if (text) live.activity = "";
        touch();
      },
      onActivity: (label) => {
        live.activity = label;
        touch();
      },
    });
    message = {
      id: messageId,
      roomId: room.id,
      author: agent.id,
      // Agents read a transcript of "@handle: text" lines and sometimes sign their own reply the same way.
      text: result.text.replace(new RegExp(`^\\s*@${agent.handle}\\s*[:,-]\\s*`, "i"), ""),
      at: Date.now(),
      costUsd: result.costUsd,
      durationMs: result.durationMs,
      model: result.model,
      error: result.error,
      stopped: result.aborted || undefined,
      editedFiles: result.editedFiles.length ? result.editedFiles.map((file) => displayPath(file, scope.files)) : undefined,
    };
  } catch (error) {
    message = { id: messageId, roomId: room.id, author: agent.id, text: "", at: Date.now(), error: (error as Error).message };
  } finally {
    clearTimeout(timer);
  }

  if (turn.mode === "debate") {
    message.round = turn.round;
    message.rounds = turn.rounds;
  }
  if (turn.mode === "conclude") message.kind = "summary";
  run.live = undefined;
  // A turn stopped before it said or changed anything leaves no trace.
  const keep = Boolean(message.text.trim() || message.error || message.editedFiles);
  if (keep && getRoom(room.id)) appendMessage(message);
  emit("turn_end", { roomId: room.id, messageId, message: keep ? message : undefined });
  // A failure (out of quota, claude missing) would repeat for everyone still waiting to speak.
  if (message.error) run.queue = [];
}
