/**
 * Decides who speaks in a room and runs their turns one after another.
 *
 * Agents only ever speak because the admin did something: sent a message, asked for
 * another round, or asked for a wrap-up. Every plan is a fixed list of turns, so a
 * room always comes to rest on its own.
 */
import { EventEmitter } from "node:events";
import path from "node:path";
import { getAgent, getConfig, getProject, listAgents } from "./agents.ts";
import { runClaudeTurn } from "./claude.ts";
import { discoverProjects, overviewSnapshot, projectSnapshot } from "./projects.ts";
import { type Scope, systemPrompt, turnPrompt } from "./prompts.ts";
import { appendMessage, getRoom, listMessages, SANDBOX_DIR } from "./store.ts";
import type { Agent, Message, Room, TurnSpec } from "./types.ts";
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

function debatePlan(members: Agent[], rounds: number): TurnSpec[] {
  // Agents that bring facts (a project's state, the overview) go first, so the role agents have something to argue about.
  const order = [...members.filter((member) => member.kind !== "role"), ...members.filter((member) => member.kind === "role")];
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
  if (room.kind === "dm") {
    start(room, members.slice(0, 1).map((agent) => ({ agentId: agent.id, mode: "reply", round: 1, rounds: 1 })));
  } else if (named.length) {
    start(room, named.map((agent) => ({ agentId: agent.id, mode: "mention", round: 1, rounds: 1 })));
  } else {
    start(room, debatePlan(members, room.rounds));
  }
  return message;
}

/** One more pass of the group on what has been said so far, without a new admin message. */
export function continueRoom(room: Room, rounds = 1): void {
  start(room, debatePlan(membersOf(room), Math.min(Math.max(rounds, 1), MAX_ROUNDS)));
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

async function snapshotFor(agent: Agent): Promise<string | undefined> {
  if (agent.kind === "project") {
    const project = getProject(agent.id);
    return project ? projectSnapshot(project) : undefined;
  }
  if (agent.kind === "overview") {
    const agents = listAgents();
    const visible = new Set(agents.filter((each) => each.kind === "project" && !each.hidden).map((each) => each.id));
    const handles = new Map(agents.map((each) => [each.id, each.handle]));
    return overviewSnapshot(discoverProjects().filter((project) => visible.has(project.id)), handles);
  }
  return undefined;
}

/**
 * What this agent may do with files on this turn.
 *
 * A project agent reaches its own project; a role agent reaches the projects that have an
 * agent in the room. Edit rights count only when the admin addressed the agent directly:
 * in an open round every member speaks, and they would all be changing files at once.
 */
function scopeFor(agent: Agent, members: Agent[], turn: TurnSpec): Scope {
  const candidates = agent.kind === "project" ? [agent] : agent.kind === "role" ? members.filter((member) => member.kind === "project") : [];
  const projects = candidates.filter((project) => project.projectPath && !project.missing);
  const granted = projects.length ? (agent.access ?? "none") : "none";
  const direct = turn.mode === "reply" || turn.mode === "mention";
  return { level: granted === "edit" && !direct ? "read" : granted, projects, editHeld: granted === "edit" && !direct };
}

/** A changed file as the admin would name it: relative to its project, with the project named when several are in reach. */
function displayPath(file: string, projects: Agent[]): string {
  for (const project of projects) {
    const relative = path.relative(project.projectPath!, file);
    if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
      const shown = relative.split(path.sep).join("/");
      return projects.length > 1 ? `${project.name}: ${shown}` : shown;
    }
  }
  return file;
}

const TOOLS: Record<Scope["level"], string[]> = {
  none: [],
  read: ["Read", "Grep", "Glob"],
  edit: ["Read", "Grep", "Glob", "Edit", "Write"],
};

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
    const scope = scopeFor(agent, members, turn);
    const dirs = scope.level === "none" ? [] : scope.projects.map((project) => project.projectPath!);
    const result = await runClaudeTurn({
      systemPrompt: systemPrompt(agent, room, members, userName, scope),
      prompt: turnPrompt({
        agent,
        room,
        agents: new Map(allAgents.map((each) => [each.id, each])),
        messages: listMessages(room.id),
        snapshot: await snapshotFor(agent),
        userName,
        turn,
      }),
      cwd: dirs[0] ?? SANDBOX_DIR,
      addDirs: dirs.slice(1),
      tools: TOOLS[scope.level],
      allowEdits: scope.level === "edit",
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
      text: result.text,
      at: Date.now(),
      costUsd: result.costUsd,
      durationMs: result.durationMs,
      model: result.model,
      error: result.error,
      stopped: result.aborted || undefined,
      editedFiles: result.editedFiles.length ? result.editedFiles.map((file) => displayPath(file, scope.projects)) : undefined,
    };
  } catch (error) {
    message = { id: messageId, roomId: room.id, author: agent.id, text: "", at: Date.now(), error: (error as Error).message };
  } finally {
    clearTimeout(timer);
  }

  if (room.kind === "group" && turn.mode === "debate") {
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
