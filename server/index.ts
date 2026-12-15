/** HTTP API, live event stream and static files. Listens on this machine only. */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { cleanPerms, getConfig, getProject, listAgents, listProjects, REPORTER_ID } from "./agents.ts";
import { findClaude } from "./claude.ts";
import { MODELS } from "./models.ts";
import { boardStatus, discoverProjects } from "./projects.ts";
import { bus, concludeRoom, continueRoom, decideAction, isRunning, liveTurns, MAX_ROUNDS, postUserMessage, stopRoom } from "./runs.ts";
import { addRoom, clearMessages, deleteRoom, getRoom, initStore, listMessages, listRooms, ROOT, saveConfig, saveRooms } from "./store.ts";
import { PERMS, type Agent, type Perm, type Room } from "./types.ts";
import { clip, colorFor, newId } from "./util.ts";

const PORT = Number(process.env.PORT) || 4317;
const HOST = "127.0.0.1";
const WEB_DIR = path.join(ROOT, "web");
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};

function text(value: unknown, max: number, fallback = ""): string {
  return typeof value === "string" ? value.trim().slice(0, max) : fallback;
}

function modelName(value: unknown): string {
  const model = text(value, 60);
  if (model && !/^[\w.[\]-]+$/.test(model)) fail(400, "Tên model không hợp lệ.");
  return model;
}

function permsOf(value: unknown): Perm[] {
  if (!Array.isArray(value) || value.some((perm) => !PERMS.includes(perm))) fail(400, "Danh sách quyền không hợp lệ.");
  return cleanPerms(value);
}

function roundsOf(value: unknown, fallback: number): number {
  const rounds = Number(value);
  return Number.isInteger(rounds) && rounds >= 1 && rounds <= MAX_ROUNDS ? rounds : fallback;
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 1_000_000) fail(413, "Nội dung quá lớn.");
    chunks.push(chunk as Buffer);
  }
  if (!size) return {};
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return body && typeof body === "object" ? body : {};
  } catch {
    return fail(400, "JSON không hợp lệ.");
  }
}

const changed = (): void => void bus.emit("event", { type: "state" });

function roomView(room: Room) {
  const last = listMessages(room.id).at(-1);
  // One plain line for the sidebar: no markdown marks, no line breaks.
  const preview = (last?.text || last?.error || "").replace(/[*_`#>|]/g, "").replace(/\s+/g, " ");
  // A project's room carries the project's current name.
  const name = room.kind === "project" ? (getProject(room.id)?.name ?? room.name) : room.name;
  return { ...room, name, running: isRunning(room.id), lastAt: last?.at ?? room.createdAt, lastText: clip(preview, 80) };
}

function state(rescan: boolean) {
  const projects = listProjects(rescan);
  const config = getConfig();
  return {
    userName: config.userName,
    defaultModel: config.defaultModel ?? "",
    models: MODELS,
    agents: listAgents(),
    projects,
    rooms: listRooms().map(roomView),
    live: liveTurns(),
    maxRounds: MAX_ROUNDS,
  };
}

function idsOf(value: unknown, known: Set<string>, max: number, tooMany: string): string[] {
  const ids = Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string" && known.has(id)))] : [];
  if (ids.length > max) fail(400, tooMany);
  return ids;
}

const memberIds = (value: unknown): string[] => idsOf(value, new Set(listAgents().map((agent) => agent.id)), 12, "Tối đa 12 agent trong một phòng.");
const projectIds = (value: unknown): string[] => idsOf(value, new Set(listProjects().map((project) => project.id)), 6, "Tối đa 6 project trong một group.");

function requireRoom(id: string): Room {
  return getRoom(id) ?? fail(404, "Không tìm thấy phòng.");
}

async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<unknown> {
  const method = req.method ?? "GET";
  const parts = url.pathname.split("/").filter(Boolean).slice(1);
  const [head, id, tail] = parts;

  if (head === "state" && method === "GET") return state(url.searchParams.has("rescan"));

  if (head === "board" && method === "GET") {
    // Straight from git and the session logs: looking at the board never runs an agent.
    const wanted = new Set(
      listProjects(true)
        .filter((project) => !project.hidden || url.searchParams.has("hidden"))
        .map((project) => project.id),
    );
    return { at: Date.now(), projects: await boardStatus(discoverProjects().filter((info) => wanted.has(info.id))) };
  }

  if (head === "config" && method === "PATCH") {
    const body = await readBody(req);
    const userName = text(body.userName, 40);
    if (userName) getConfig().userName = userName;
    if (body.defaultModel !== undefined) getConfig().defaultModel = modelName(body.defaultModel);
    saveConfig();
    changed();
    return { ok: true };
  }

  if (head === "dm" && method === "POST") {
    const body = await readBody(req);
    const agent = listAgents().find((each) => each.id === body.agentId) ?? fail(404, "Không tìm thấy agent.");
    const roomId = `dm_${agent.id}`;
    let room = getRoom(roomId);
    if (!room) {
      room = { id: roomId, kind: "dm", name: agent.name, memberIds: [agent.id], rounds: 1, createdAt: Date.now() };
      addRoom(room);
      changed();
    }
    return roomView(room);
  }

  if (head === "project-room" && method === "POST") {
    const body = await readBody(req);
    const project = listProjects().find((each) => each.id === body.projectId) ?? fail(404, "Không tìm thấy project.");
    let room = getRoom(project.id);
    if (!room) {
      // The progress reporter is there from the start; the admin adds whoever else they want.
      const reporter = listAgents().find((agent) => agent.id === REPORTER_ID && !agent.hidden);
      room = { id: project.id, kind: "project", name: project.name, memberIds: reporter ? [reporter.id] : [], rounds: 1, createdAt: Date.now(), projectIds: [project.id] };
      addRoom(room);
      changed();
    }
    return roomView(room);
  }

  if (head === "projects" && id && method === "PATCH") {
    const body = await readBody(req);
    const project = listProjects().find((each) => each.id === id) ?? fail(404, "Không tìm thấy project.");
    const settings = (getConfig().projects[project.id] ??= {});
    if (body.name !== undefined) {
      const name = text(body.name, 60);
      if (name) settings.name = name;
      else delete settings.name;
    }
    if (body.note !== undefined) settings.note = text(body.note, 6000);
    if (body.hidden !== undefined) settings.hidden = Boolean(body.hidden);
    if (body.exception !== undefined) {
      // The admin says what the agent may do in this project; what is stored is how that differs from the agent's defaults.
      const input = (body.exception ?? {}) as Record<string, unknown>;
      const agent = listAgents().find((each) => each.id === input.agentId && each.kind === "role") ?? fail(404, "Không tìm thấy agent.");
      const exceptions = (settings.exceptions ??= {});
      if (input.perms === null || input.perms === undefined) {
        delete exceptions[agent.id];
      } else {
        const wanted = permsOf(input.perms);
        const add = wanted.filter((perm) => !agent.perms.includes(perm));
        const remove = agent.perms.filter((perm) => !wanted.includes(perm));
        if (add.length || remove.length) exceptions[agent.id] = { add, remove };
        else delete exceptions[agent.id];
      }
    }
    saveConfig();
    changed();
    return { ok: true };
  }

  if (head === "rooms" && !id && method === "POST") {
    const body = await readBody(req);
    const members = memberIds(body.memberIds);
    if (!members.length) fail(400, "Chọn ít nhất một agent.");
    const room: Room = {
      id: newId("g"),
      kind: "group",
      name: text(body.name, 60) || "Group mới",
      memberIds: members,
      rounds: roundsOf(body.rounds, 2),
      createdAt: Date.now(),
      projectIds: projectIds(body.projectIds),
    };
    addRoom(room);
    changed();
    return roomView(room);
  }

  if (head === "rooms" && id) {
    const room = requireRoom(id);
    if (!tail && method === "PATCH") {
      const body = await readBody(req);
      if (room.kind === "group") {
        if (body.name !== undefined) room.name = text(body.name, 60) || room.name;
        if (body.memberIds !== undefined) {
          const members = memberIds(body.memberIds);
          if (!members.length) fail(400, "Group phải có ít nhất một agent.");
          room.memberIds = members;
        }
        if (body.rounds !== undefined) room.rounds = roundsOf(body.rounds, room.rounds);
        if (body.projectIds !== undefined) room.projectIds = projectIds(body.projectIds);
      } else if (room.kind === "project" && body.memberIds !== undefined) {
        // A project's room may be left empty; messages then wait for an agent to be added.
        room.memberIds = memberIds(body.memberIds);
      }
      saveRooms();
      changed();
      return roomView(room);
    }
    if (!tail && method === "DELETE") {
      stopRoom(room.id);
      deleteRoom(room.id);
      changed();
      return { ok: true };
    }
    if (tail === "messages" && method === "GET") return listMessages(room.id);
    if (tail === "messages" && method === "DELETE") {
      stopRoom(room.id);
      clearMessages(room.id);
      changed();
      return { ok: true };
    }
    if (tail === "messages" && method === "POST") {
      const body = await readBody(req);
      const message = text(body.text, 20_000);
      if (!message) fail(400, "Tin nhắn trống.");
      return postUserMessage(room, message);
    }
    if (tail === "continue" && method === "POST") {
      continueRoom(room, 1);
      return { ok: true };
    }
    if (tail === "conclude" && method === "POST") {
      const body = await readBody(req);
      return { agentId: concludeRoom(room, text(body.agentId, 40) || undefined) };
    }
    if (tail === "actions" && method === "POST") {
      // The admin's yes or no to a push an agent asked for.
      const body = await readBody(req);
      const problem = await decideAction(room, text(body.messageId, 40), text(body.actionId, 40), body.approve === true);
      if (problem) fail(409, problem);
      return { ok: true };
    }
    if (tail === "stop" && method === "POST") {
      stopRoom(room.id);
      return { ok: true };
    }
  }

  if (head === "agents" && !id && method === "POST") {
    const body = await readBody(req);
    const name = text(body.name, 40) || fail(400, "Agent cần có tên.");
    const roleId = newId("r");
    const role: Agent = {
      id: roleId,
      kind: "role",
      name,
      handle: "",
      tagline: text(body.tagline, 80),
      persona: text(body.persona, 6000),
      model: modelName(body.model),
      // New agents can look and nothing more, until the admin turns more on.
      perms: body.perms === undefined ? ["read", "search"] : permsOf(body.perms),
      color: colorFor(roleId),
    };
    getConfig().roles.push(role);
    saveConfig();
    changed();
    return role;
  }

  if (head === "agents" && id && method === "PATCH") {
    const body = await readBody(req);
    const config = getConfig();
    const agent = listAgents().find((each) => each.id === id) ?? fail(404, "Không tìm thấy agent.");
    // Roles are stored whole; the overview agent is built in, so only the admin's changes to it are stored.
    const target: Partial<Agent> = agent.kind === "role" ? config.roles.find((role) => role.id === id)! : (config.overrides[id] ??= {});
    if (body.name !== undefined) {
      const name = text(body.name, 40);
      if (name) target.name = name;
      else if (agent.kind !== "role") delete target.name;
    }
    if (body.tagline !== undefined && agent.kind === "role") target.tagline = text(body.tagline, 80);
    if (body.persona !== undefined) target.persona = text(body.persona, 6000);
    if (body.model !== undefined) target.model = modelName(body.model);
    if (agent.kind === "role") {
      if (body.hidden !== undefined) target.hidden = Boolean(body.hidden);
      if (body.perms !== undefined) target.perms = permsOf(body.perms);
    }
    saveConfig();
    changed();
    return { ok: true };
  }

  if (head === "agents" && id && method === "DELETE") {
    const config = getConfig();
    if (!config.roles.some((role) => role.id === id)) fail(400, "Không xoá được agent này.");
    config.roles = config.roles.filter((role) => role.id !== id);
    for (const settings of Object.values(config.projects)) delete settings.exceptions?.[id];
    saveConfig();
    if (getRoom(`dm_${id}`)) deleteRoom(`dm_${id}`);
    for (const room of listRooms()) room.memberIds = room.memberIds.filter((memberId) => memberId !== id);
    saveRooms();
    changed();
    return { ok: true };
  }

  return fail(404, "Không có API này.");
}

function events(req: http.IncomingMessage, res: http.ServerResponse): void {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const send = (event: unknown) => res.write(`data: ${JSON.stringify(event)}\n\n`);
  send({ type: "hello" });
  const beat = setInterval(() => res.write(": ping\n\n"), 25_000);
  bus.on("event", send);
  req.on("close", () => {
    clearInterval(beat);
    bus.off("event", send);
  });
}

function serveStatic(res: http.ServerResponse, pathname: string): void {
  const file = path.normalize(path.join(WEB_DIR, pathname === "/" ? "index.html" : pathname));
  if (!file.startsWith(WEB_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Không tìm thấy.");
    return;
  }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);
  // Agents can read local files, so only pages served from here may talk to this server.
  const allowedHosts = [`${HOST}:${PORT}`, `localhost:${PORT}`];
  const origin = req.headers.origin;
  if (!allowedHosts.includes(req.headers.host ?? "") || (origin && !allowedHosts.some((host) => origin === `http://${host}`))) {
    res.writeHead(403, { "content-type": "text/plain; charset=utf-8" }).end("Chỉ truy cập được từ máy này.");
    return;
  }
  if (url.pathname === "/api/events") return events(req, res);
  if (!url.pathname.startsWith("/api/")) return serveStatic(res, decodeURIComponent(url.pathname));
  if (req.method !== "GET" && !String(req.headers["content-type"] ?? "").startsWith("application/json")) {
    res.writeHead(415, { "content-type": "application/json" }).end(JSON.stringify({ error: "Cần content-type application/json." }));
    return;
  }
  api(req, res, url).then(
    (result) => res.writeHead(200, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(result ?? null)),
    (error: Error) => {
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 500) console.error(error);
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify({ error: error.message }));
    },
  );
});

initStore();
// Reads the stored data, and converts it first when it is from before projects became rooms.
getConfig();
server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EADDRINUSE") throw error;
  console.error(`Cổng ${PORT} đang được dùng. Có thể app đã chạy sẵn: mở http://${HOST}:${PORT}. Muốn chạy thêm bản nữa thì đặt biến PORT khác.`);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  let claude = "";
  try {
    claude = findClaude();
  } catch (error) {
    console.warn(`\n! ${(error as Error).message}\n`);
  }
  console.log(`Agent Conversation: http://${HOST}:${PORT}`);
  console.log(`  ${listProjects().filter((project) => !project.hidden).length} project, ${listAgents().length} agent${claude ? `, claude: ${claude}` : ""}`);
});
