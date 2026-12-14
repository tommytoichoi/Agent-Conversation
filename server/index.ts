/** HTTP API, live event stream and static files. Listens on this machine only. */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { getConfig, listAgents } from "./agents.ts";
import { findClaude } from "./claude.ts";
import { MODELS } from "./models.ts";
import { bus, concludeRoom, continueRoom, isRunning, liveTurns, MAX_ROUNDS, postUserMessage, stopRoom } from "./runs.ts";
import { addRoom, clearMessages, deleteRoom, getRoom, initStore, listMessages, listRooms, ROOT, saveConfig, saveRooms } from "./store.ts";
import { ACCESS_LEVELS, type Access, type Agent, type Room } from "./types.ts";
import { clip, colorFor, newId } from "./util.ts";

const PORT = Number(process.env.PORT) || 4317;
const HOST = "127.0.0.1";
const WEB_DIR = path.join(ROOT, "web");
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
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

function accessOf(value: unknown): Access {
  return ACCESS_LEVELS.find((level) => level === value) ?? fail(400, "Mức quyền không hợp lệ.");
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
  return { ...room, running: isRunning(room.id), lastAt: last?.at ?? room.createdAt, lastText: clip(preview, 80) };
}

function state(rescan: boolean) {
  const agents = listAgents(rescan);
  const config = getConfig();
  return { userName: config.userName, defaultModel: config.defaultModel ?? "", models: MODELS, agents, rooms: listRooms().map(roomView), live: liveTurns(), maxRounds: MAX_ROUNDS };
}

function memberIds(value: unknown): string[] {
  const known = new Set(listAgents().map((agent) => agent.id));
  const ids = Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string" && known.has(id)))] : [];
  if (ids.length > 12) fail(400, "Tối đa 12 agent trong một group.");
  return ids;
}

function requireRoom(id: string): Room {
  return getRoom(id) ?? fail(404, "Không tìm thấy phòng.");
}

async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<unknown> {
  const method = req.method ?? "GET";
  const parts = url.pathname.split("/").filter(Boolean).slice(1);
  const [head, id, tail] = parts;

  if (head === "state" && method === "GET") return state(url.searchParams.has("rescan"));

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
      access: body.access === undefined ? "read" : accessOf(body.access),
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
    // Roles are stored whole; project and overview agents are discovered, so only the admin's changes are stored.
    const target: Partial<Agent> = agent.kind === "role" ? config.roles.find((role) => role.id === id)! : (config.overrides[id] ??= {});
    if (body.name !== undefined) {
      const name = text(body.name, 40);
      if (name) target.name = name;
      else if (agent.kind !== "role") delete target.name;
    }
    if (body.tagline !== undefined && agent.kind === "role") target.tagline = text(body.tagline, 80);
    if (body.persona !== undefined) target.persona = text(body.persona, 6000);
    if (body.model !== undefined) target.model = modelName(body.model);
    if (body.hidden !== undefined) target.hidden = Boolean(body.hidden);
    if (body.access !== undefined && agent.kind !== "overview") target.access = accessOf(body.access);
    saveConfig();
    changed();
    return { ok: true };
  }

  if (head === "agents" && id && method === "DELETE") {
    const config = getConfig();
    if (!config.roles.some((role) => role.id === id)) fail(400, "Chỉ xoá được agent vai trò. Agent project thì ẩn đi.");
    config.roles = config.roles.filter((role) => role.id !== id);
    saveConfig();
    if (getRoom(`dm_${id}`)) deleteRoom(`dm_${id}`);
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
  const agents = listAgents();
  console.log(`Agent Conversation: http://${HOST}:${PORT}`);
  console.log(`  ${agents.filter((agent) => agent.kind === "project").length} project, ${agents.filter((agent) => agent.kind === "role").length} vai trò${claude ? `, claude: ${claude}` : ""}`);
});
