import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Config, Message, Room } from "./types.ts";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DATA_DIR = process.env.AGENT_CONV_DATA ? path.resolve(process.env.AGENT_CONV_DATA) : path.join(ROOT, "data");
export const TMP_DIR = path.join(DATA_DIR, "tmp");
/** Empty folder that agents without a project run in, so they have nothing to read. */
export const SANDBOX_DIR = path.join(DATA_DIR, "sandbox");

const MESSAGES_DIR = path.join(DATA_DIR, "messages");
const CONFIG_FILE = path.join(DATA_DIR, "config.json");
const ROOMS_FILE = path.join(DATA_DIR, "rooms.json");

export function initStore(): void {
  for (const dir of [DATA_DIR, TMP_DIR, SANDBOX_DIR, MESSAGES_DIR]) fs.mkdirSync(dir, { recursive: true });
  for (const file of fs.readdirSync(TMP_DIR)) fs.rmSync(path.join(TMP_DIR, file), { force: true });
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`Không đọc được ${file}: ${(error as Error).message}`);
  }
}

function writeJson(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

let config: Config | undefined;

export function loadConfig(defaults: () => Config): Config {
  if (!config) {
    config = readJson<Config>(CONFIG_FILE);
    if (!config) {
      config = defaults();
      writeJson(CONFIG_FILE, config);
    }
    config.roles ??= [];
    config.overrides ??= {};
    config.projects ??= {};
  }
  return config;
}

export function saveConfig(): void {
  if (config) writeJson(CONFIG_FILE, config);
}

let rooms: Room[] | undefined;

export function listRooms(): Room[] {
  rooms ??= readJson<Room[]>(ROOMS_FILE) ?? [];
  return rooms;
}

export function getRoom(id: string): Room | undefined {
  return listRooms().find((room) => room.id === id);
}

export function setRooms(next: Room[]): void {
  rooms = next;
  saveRooms();
}

export function saveRooms(): void {
  writeJson(ROOMS_FILE, listRooms());
}

export function addRoom(room: Room): void {
  listRooms().push(room);
  saveRooms();
}

export function deleteRoom(id: string): void {
  rooms = listRooms().filter((room) => room.id !== id);
  saveRooms();
  fs.rmSync(messagesFile(id), { force: true });
}

function messagesFile(roomId: string): string {
  if (!/^[a-z0-9_]+$/i.test(roomId)) throw new Error("room id không hợp lệ");
  return path.join(MESSAGES_DIR, `${roomId}.jsonl`);
}

const messageCache = new Map<string, Message[]>();

export function listMessages(roomId: string): Message[] {
  let messages = messageCache.get(roomId);
  if (!messages) {
    messages = [];
    let raw = "";
    try {
      raw = fs.readFileSync(messagesFile(roomId), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        messages.push(JSON.parse(line) as Message);
      } catch {
        // A half-written last line after a crash: skip it, keep the rest.
      }
    }
    messageCache.set(roomId, messages);
  }
  return messages;
}

export function appendMessage(message: Message): void {
  listMessages(message.roomId).push(message);
  fs.appendFileSync(messagesFile(message.roomId), `${JSON.stringify(message)}\n`);
}

/** Writes a room's messages out again, after one of them was changed in place. */
export function saveMessages(roomId: string): void {
  const file = messagesFile(roomId);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, listMessages(roomId).map((message) => `${JSON.stringify(message)}\n`).join(""));
  fs.renameSync(tmp, file);
}

/** Moves a room's messages to another room id, passing each one through `change`. */
export function moveMessages(fromId: string, toId: string, change: (message: Message) => Message): void {
  const incoming = listMessages(fromId).map((message) => change({ ...message, roomId: toId }));
  const moved = fromId === toId ? incoming : [...listMessages(toId), ...incoming].sort((a, b) => a.at - b.at);
  if (moved.length) fs.writeFileSync(messagesFile(toId), moved.map((message) => `${JSON.stringify(message)}\n`).join(""));
  messageCache.set(toId, moved);
  if (fromId !== toId) {
    messageCache.delete(fromId);
    fs.rmSync(messagesFile(fromId), { force: true });
  }
}

/** Copies the config, the rooms and every message into a folder next to them. Returns the folder, or nothing when it already exists. */
export function backupData(name: string): string | undefined {
  const target = path.join(DATA_DIR, name);
  if (fs.existsSync(target)) return undefined;
  fs.mkdirSync(target, { recursive: true });
  for (const file of [CONFIG_FILE, ROOMS_FILE]) if (fs.existsSync(file)) fs.copyFileSync(file, path.join(target, path.basename(file)));
  if (fs.existsSync(MESSAGES_DIR)) fs.cpSync(MESSAGES_DIR, path.join(target, "messages"), { recursive: true });
  return target;
}

export function clearMessages(roomId: string): void {
  messageCache.set(roomId, []);
  fs.rmSync(messagesFile(roomId), { force: true });
}
