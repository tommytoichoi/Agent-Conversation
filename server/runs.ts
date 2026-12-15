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
import { extractActions, performActions, runPush } from "./gitactions.ts";
import { gitSnapshot, overviewSnapshot, projectSnapshot } from "./projects.ts";
import { type Scope, systemPrompt, type Team, turnPrompt } from "./prompts.ts";
import { appendMessage, getRoom, listMessages, listRooms, SANDBOX_DIR, saveMessages } from "./store.ts";
import { GIT_PERMS, type Agent, type GitAction, type Message, type Perm, type Project, type Room, type TurnSpec } from "./types.ts";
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
  // An agent that may ask for git commands needs to see what there is to commit, even without the session log.
  for (const { project } of scope.git) {
    const info = scope.progress.includes(project) ? undefined : getProjectInfo(project.id);
    if (info) snapshots.push(await gitSnapshot({ ...info, name: project.name }));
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
 * every member speaks, and they would all be changing files at once. The same goes for asking
 * the app to run git. Git rights are kept per project, because the app runs those commands
 * itself and knows which project each one is for.
 */
function scopeFor(agent: Agent, room: Room, turn: TurnSpec): Scope {
  const attached = projectsOf(room);
  if (agent.kind === "overview") return { room: attached, files: [], perms: [], progress: [], editHeld: false, git: [], gitHeld: false };
  const each = attached.map((project) => ({ project, perms: permsIn(agent, project) }));
  const reachable = each.filter(({ project, perms }) => !project.missing && FILE_PERMS.some((perm) => perms.includes(perm)));
  const shared = FILE_PERMS.filter((perm) => reachable.length > 0 && reachable.every(({ perms }) => perms.includes(perm)));
  const direct = turn.mode === "reply" || turn.mode === "mention";
  const editHeld = shared.includes("edit") && !direct;
  const git = each.map(({ project, perms }) => ({ project, perms: perms.filter((perm) => GIT_PERMS.includes(perm)) })).filter(({ project, perms }) => perms.length > 0 && !project.missing);
  return {
    room: attached,
    files: shared.length ? reachable.map(({ project }) => project) : [],
    perms: editHeld ? shared.filter((perm) => perm !== "edit") : shared,
    progress: each.filter(({ perms }) => perms.includes("progress")).map(({ project }) => project),
    editHeld,
    git: direct ? git : [],
    gitHeld: !direct && git.length > 0,
  };
}

const CAN: Record<Perm, string> = {
  read: "open files",
  search: "search the code",
  progress: "see the project's status and session log",
  edit: "change files",
  commit: "git commit",
  push: "git push",
  revert: "git revert",
};

const abilities = (perms: Perm[]): string => (perms.length ? perms.map((perm) => CAN[perm]).join(", ") : "nothing with files or git");

/** Who can do what, in words: the other members' rights in this room, and for the overview agent a directory of every agent. */
function teamFor(agent: Agent, room: Room, members: Agent[]): Team {
  const attached = projectsOf(room);
  const rights = new Map<string, string>();
  for (const member of members) {
    if (member.id === agent.id || member.kind === "overview" || !attached.length) continue;
    rights.set(member.id, attached.length === 1 ? abilities(permsIn(member, attached[0]!)) : attached.map((project) => `in "${project.name}": ${abilities(permsIn(member, project))}`).join("; "));
  }
  if (agent.kind !== "overview") return { rights };

  const projects = listProjects().filter((project) => !project.hidden);
  const rooms = listRooms();
  const lines = listAgents()
    .filter((each) => each.kind === "role" && !each.hidden)
    .map((each) => {
      let line = `- @${each.handle} (${each.name}, ${each.tagline}). In any project: ${abilities(each.perms)}.`;
      const differs = projects.filter((project) => project.exceptions[each.id]);
      if (differs.length) line += ` Different in ${differs.map((project) => `"${project.name}": ${abilities(permsIn(each, project))}`).join("; ")}.`;
      const sits = rooms.filter((other) => other.kind !== "dm" && other.memberIds.includes(each.id));
      const named = sits.map((other) => (other.kind === "project" ? `the room of project "${projects.find((project) => project.id === other.id)?.name ?? other.name}"` : `the group "${other.name}"`));
      line += named.length ? ` Is in ${named.join(", ")}.` : ` Is in no room yet; ${getConfig().userName} can add it to a project's room.`;
      return line;
    });
  return { rights, directory: lines.join("\n") || "(no agents set up yet)" };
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
      systemPrompt: systemPrompt(agent, room, members, userName, scope, teamFor(agent, room, members)),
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
    // A reply that was cut short or failed asks for nothing.
    const asked = result.aborted || result.error ? { text: message.text, requests: [] } : extractActions(message.text);
    if (asked.requests.length) {
      live.activity = "Đang chạy lệnh git";
      emit("turn", { live });
      message.text = asked.text;
      message.actions = await performActions(asked.requests, scope.room, scope.git, scope.gitHeld);
    }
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
  const keep = Boolean(message.text.trim() || message.error || message.editedFiles || message.actions);
  if (keep && getRoom(room.id)) appendMessage(message);
  emit("turn_end", { roomId: room.id, messageId, message: keep ? message : undefined });
  // A failure (out of quota, claude missing) would repeat for everyone still waiting to speak.
  if (message.error) run.queue = [];
}

const deciding = new Set<string>();

/**
 * The admin's answer to a push an agent asked for. Yes runs it; no closes it.
 * Returns a sentence when there is nothing to answer.
 */
export async function decideAction(room: Room, messageId: string, actionId: string, approve: boolean): Promise<string | undefined> {
  const message = listMessages(room.id).find((each) => each.id === messageId);
  const action: GitAction | undefined = message?.actions?.find((each) => each.id === actionId);
  if (!message || !action) return "Không tìm thấy lệnh này.";
  if (action.status !== "waiting" || deciding.has(action.id)) return "Lệnh này đã được xử lý rồi.";
  deciding.add(action.id);
  try {
    if (!approve) {
      Object.assign(action, { status: "declined", detail: undefined });
    } else {
      const project = listProjects().find((each) => each.id === action.projectId);
      const outcome = project && !project.missing ? await runPush(project, action) : { status: "failed" as const, summary: "git push không chạy được", detail: "Project này không còn trên máy." };
      // In a room with several projects each line starts with the project's name; keep it.
      const lead = project && action.summary.startsWith(`${project.name}: `) ? `${project.name}: ` : "";
      Object.assign(action, outcome, { summary: lead + outcome.summary });
    }
    saveMessages(room.id);
    emit("message_update", { roomId: room.id, message });
  } finally {
    deciding.delete(action.id);
  }
  return undefined;
}
