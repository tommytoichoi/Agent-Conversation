/**
 * Finds the projects Claude Code has been used in on this machine and turns each one's
 * recent session log and git state into a text snapshot an agent can answer from.
 * Everything here only reads.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { clip, localStamp, relTime, shortHash } from "./util.ts";

export const CLAUDE_PROJECTS_DIR = process.env.CLAUDE_PROJECTS_DIR ?? path.join(os.homedir(), ".claude", "projects");

interface SessionFile {
  file: string;
  mtime: number;
  size: number;
}

export interface ProjectInfo {
  id: string;
  name: string;
  projectPath: string;
  sessionDir: string;
  lastActivity: number;
  automated: boolean;
  missing: boolean;
  sessions: SessionFile[];
}

interface Entry {
  role: "user" | "assistant";
  text: string;
  at: number;
}

interface SessionDigest {
  title?: string;
  branch?: string;
  lastAt?: number;
  entries: Entry[];
  editedFiles: string[];
  toolUses: number;
}

type LogRecord = Record<string, any>;

const DAY = 86_400_000;

// ---------------------------------------------------------------- discovery

function readHead(file: string, bytes: number): LogRecord[] {
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const read = fs.readSync(fd, buffer, 0, bytes, 0);
    const lines = buffer.subarray(0, read).toString("utf8").split("\n");
    if (read === bytes) lines.pop();
    return parseLines(lines);
  } finally {
    fs.closeSync(fd);
  }
}

function parseLines(lines: string[]): LogRecord[] {
  const records: LogRecord[] = [];
  for (const line of lines) {
    if (line.length < 2) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      // Partial line at a read boundary.
    }
  }
  return records;
}

const headCache = new Map<string, { cwd?: string; entrypoint?: string }>();

/** Where a session ran and what started it. Both are fixed for the life of the file. */
function sessionHead(file: string): { cwd?: string; entrypoint?: string } {
  let head = headCache.get(file);
  if (!head) {
    head = {};
    for (const bytes of [65_536, 1_048_576]) {
      for (const record of readHead(file, bytes)) {
        head.cwd ??= typeof record.cwd === "string" ? record.cwd : undefined;
        head.entrypoint ??= typeof record.entrypoint === "string" ? record.entrypoint : undefined;
        if (head.cwd && head.entrypoint) break;
      }
      if (head.cwd) break;
    }
    headCache.set(file, head);
  }
  return head;
}

const isScripted = (entrypoint: string | undefined): boolean => Boolean(entrypoint?.startsWith("sdk"));

let discovered: { at: number; projects: ProjectInfo[] } | undefined;

export function discoverProjects(force = false): ProjectInfo[] {
  if (!force && discovered && Date.now() - discovered.at < 30_000) return discovered.projects;
  const projects: ProjectInfo[] = [];
  let dirNames: string[] = [];
  try {
    dirNames = fs.readdirSync(CLAUDE_PROJECTS_DIR);
  } catch {
    // Claude Code has never run here: no projects.
  }
  for (const dirName of dirNames) {
    const sessionDir = path.join(CLAUDE_PROJECTS_DIR, dirName);
    const sessions: SessionFile[] = [];
    try {
      for (const name of fs.readdirSync(sessionDir)) {
        if (!name.endsWith(".jsonl")) continue;
        const file = path.join(sessionDir, name);
        const stat = fs.statSync(file);
        if (stat.isFile() && stat.size > 0) sessions.push({ file, mtime: stat.mtimeMs, size: stat.size });
      }
    } catch {
      continue;
    }
    if (!sessions.length) continue;
    sessions.sort((a, b) => b.mtime - a.mtime);
    const heads = sessions.slice(0, 3).map((session) => sessionHead(session.file));
    const projectPath = heads.find((head) => head.cwd)?.cwd;
    if (!projectPath) continue;
    projects.push({
      id: `p_${shortHash(dirName)}`,
      name: path.basename(projectPath) || projectPath,
      projectPath,
      sessionDir,
      lastActivity: sessions[0]!.mtime,
      automated: heads.every((head) => isScripted(head.entrypoint)),
      missing: !fs.existsSync(projectPath),
      sessions,
    });
  }
  // Two projects with the same folder name: tell them apart by their parent folder.
  const counts = new Map<string, number>();
  for (const project of projects) counts.set(project.name, (counts.get(project.name) ?? 0) + 1);
  for (const project of projects) {
    if ((counts.get(project.name) ?? 0) > 1) {
      project.name = `${path.basename(path.dirname(project.projectPath))}/${project.name}`;
    }
  }
  projects.sort((a, b) => b.lastActivity - a.lastActivity);
  discovered = { at: Date.now(), projects };
  return projects;
}

// ------------------------------------------------------------ session digest

async function readTail(file: string, bytes: number): Promise<LogRecord[]> {
  const handle = await fsp.open(file, "r");
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    const lines = buffer.toString("utf8").split("\n");
    if (start > 0) lines.shift();
    return parseLines(lines);
  } finally {
    await handle.close();
  }
}

const WRAPPED = /<(system-reminder|ide_selection|ide_opened_file|local-command-stdout|local-command-stderr|local-command-caveat|command-message|command-args|task-notification|user-prompt-submit-hook)\b[^>]*>[\s\S]*?<\/\1>/g;

/** What the person typed, without the blocks the editor and harness wrap around it. */
function cleanUserText(text: string): string {
  return text
    .replace(WRAPPED, "")
    .replace(/<command-name>([\s\S]*?)<\/command-name>/g, "$1")
    .replace(/<\/?pasted_content[^>]*>/g, "")
    .trim();
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block && block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("\n");
}

function digestRecords(records: LogRecord[], projectPath: string): SessionDigest {
  const digest: SessionDigest = { entries: [], editedFiles: [], toolUses: 0 };
  const edited = new Set<string>();
  for (const record of records) {
    if (record.type === "ai-title" && typeof record.aiTitle === "string") {
      digest.title = record.aiTitle;
      continue;
    }
    if ((record.type !== "user" && record.type !== "assistant") || record.isSidechain || !record.message) continue;
    const at = Date.parse(record.timestamp ?? "") || 0;
    if (at) digest.lastAt = at;
    if (typeof record.gitBranch === "string" && record.gitBranch) digest.branch = record.gitBranch;
    if (record.type === "user") {
      if (record.isMeta || record.isCompactSummary) continue;
      const text = cleanUserText(textOf(record.message.content));
      if (text && !text.startsWith("[Request interrupted")) digest.entries.push({ role: "user", text, at });
      continue;
    }
    const text = textOf(record.message.content).trim();
    if (text) digest.entries.push({ role: "assistant", text, at });
    if (!Array.isArray(record.message.content)) continue;
    for (const block of record.message.content) {
      if (block?.type !== "tool_use") continue;
      digest.toolUses += 1;
      const target = block.input?.file_path;
      if (typeof target === "string" && /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(block.name)) {
        const relative = path.relative(projectPath, target);
        edited.add(relative && !relative.startsWith("..") ? relative : target);
      }
    }
  }
  digest.editedFiles = [...edited];
  return digest;
}

const digestCache = new Map<string, { key: string; digest: SessionDigest }>();

/**
 * Session files reach hundreds of megabytes, so only the end is read: enough of it to
 * show the last stretch of the conversation.
 */
async function sessionDigest(session: SessionFile, projectPath: string): Promise<SessionDigest> {
  const key = `${session.mtime}:${session.size}`;
  const cached = digestCache.get(session.file);
  if (cached?.key === key) return cached.digest;
  let digest: SessionDigest = { entries: [], editedFiles: [], toolUses: 0 };
  for (const bytes of [2_000_000, 8_000_000, 32_000_000]) {
    digest = digestRecords(await readTail(session.file, bytes), projectPath);
    if (digest.entries.length >= 12 || bytes >= session.size) break;
  }
  digestCache.set(session.file, { key, digest });
  return digest;
}

/** The sessions worth showing: recent ones a person drove, newest first. */
function pickSessions(project: ProjectInfo, max: number): SessionFile[] {
  const recent = project.sessions.slice(0, 8);
  const human = recent.filter((session) => !isScripted(sessionHead(session.file).entrypoint));
  const pool = human.length ? human : recent;
  const newest = pool[0]!;
  return pool.filter((session) => session === newest || newest.mtime - session.mtime < 21 * DAY).slice(0, max);
}

const shortStamp = (ts: number): string => (ts ? localStamp(ts).slice(5) : "--");

function renderSession(digest: SessionDigest, session: SessionFile, budget: number): string {
  const lastAt = digest.lastAt ?? session.mtime;
  const lines: string[] = [];
  let used = 0;
  for (let i = digest.entries.length - 1; i >= 0; i--) {
    const entry = digest.entries[i]!;
    const who = entry.role === "user" ? "ADMIN" : "CLAUDE";
    const line = `[${shortStamp(entry.at)}] ${who}: ${clip(entry.text, entry.role === "user" ? 700 : 900)}`;
    if (used + line.length > budget && lines.length) break;
    lines.unshift(line);
    used += line.length;
  }
  const header = [
    `### Session${digest.title ? ` "${digest.title}"` : ""}`,
    `Last active: ${relTime(lastAt)} (${localStamp(lastAt)})${digest.branch ? ` · branch ${digest.branch}` : ""}`,
  ];
  if (lines.length < digest.entries.length) header.push(`(earlier part of this session omitted; showing the last ${lines.length} messages)`);
  const footer = digest.editedFiles.length ? [`Files edited in the part shown: ${digest.editedFiles.slice(-25).join(", ")}`] : [];
  return [...header, ...(lines.length ? lines : ["(no readable messages)"]), ...footer].join("\n");
}

// ----------------------------------------------------------------------- git

function git(cwd: string, args: string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("git", ["-C", cwd, ...args], { timeout: 6000, windowsHide: true, maxBuffer: 4_000_000 }, (error, stdout) => {
      resolve(error ? undefined : stdout.trim());
    });
  });
}

interface GitInfo {
  branch?: string;
  lastCommitAt?: number;
  commits: string[];
  changes: string[];
}

const gitCache = new Map<string, { at: number; info: GitInfo | undefined }>();

async function gitInfo(projectPath: string): Promise<GitInfo | undefined> {
  const cached = gitCache.get(projectPath);
  if (cached && Date.now() - cached.at < 15_000) return cached.info;
  let info: GitInfo | undefined;
  if ((await git(projectPath, ["rev-parse", "--is-inside-work-tree"])) === "true") {
    const [branch, log, status, lastCommit] = await Promise.all([
      git(projectPath, ["branch", "--show-current"]),
      git(projectPath, ["log", "-12", "--date=format:%Y-%m-%d %H:%M", "--pretty=format:%h | %ad | %an | %s"]),
      git(projectPath, ["status", "--short"]),
      git(projectPath, ["log", "-1", "--format=%ct"]),
    ]);
    info = {
      branch: branch || undefined,
      lastCommitAt: lastCommit ? Number(lastCommit) * 1000 : undefined,
      commits: log ? log.split("\n") : [],
      changes: status ? status.split("\n") : [],
    };
  }
  gitCache.set(projectPath, { at: Date.now(), info });
  return info;
}

function renderGit(info: GitInfo | undefined, commitCount: number, changeCount: number): string[] {
  if (!info) return ["Git: not a git repository (or git is unavailable)."];
  const lines = [
    `Git: branch ${info.branch ?? "(detached)"}${info.lastCommitAt ? ` · last commit ${relTime(info.lastCommitAt)}` : " · no commits yet"}`,
  ];
  if (info.changes.length) {
    lines.push(`Uncommitted changes (${info.changes.length} files):`, ...info.changes.slice(0, changeCount).map((line) => `  ${line}`));
    if (info.changes.length > changeCount) lines.push(`  … and ${info.changes.length - changeCount} more`);
  } else {
    lines.push("Working tree clean.");
  }
  if (info.commits.length) lines.push("Recent commits:", ...info.commits.slice(0, commitCount).map((line) => `  ${line}`));
  return lines;
}

// ------------------------------------------------------------------ snapshots

/** Everything one project's agent is given about its project at the start of a turn. */
export async function projectSnapshot(project: ProjectInfo): Promise<string> {
  const lines = [`Project: ${project.name}`, `Path: ${project.projectPath}`, `Snapshot taken: ${localStamp(Date.now())}`];
  if (project.missing) {
    lines.push("The project folder no longer exists on disk; only the session log below is available.");
  } else {
    lines.push(...renderGit(await gitInfo(project.projectPath), 12, 30));
  }
  const sessions = pickSessions(project, 3);
  lines.push("", `Claude Code sessions in this project (${project.sessions.length} on record, newest first):`);
  for (const [index, session] of sessions.entries()) {
    const digest = await sessionDigest(session, project.projectPath);
    lines.push("", renderSession(digest, session, index === 0 ? 10_000 : 4_000));
  }
  return lines.join("\n");
}

/** A short status line-up of every project, for the agent that answers across all of them. */
export async function overviewSnapshot(projects: ProjectInfo[], handles: Map<string, string>): Promise<string> {
  const shown = projects.slice(0, 14);
  const blocks = await Promise.all(
    shown.map(async (project) => {
      const lines = [`### ${project.name} (@${handles.get(project.id) ?? "?"})`, `Path: ${project.projectPath}`];
      lines.push(`Last Claude Code activity: ${relTime(project.lastActivity)} (${localStamp(project.lastActivity)})`);
      if (!project.missing) lines.push(...renderGit(await gitInfo(project.projectPath), 3, 6));
      const session = pickSessions(project, 1)[0];
      if (session) {
        const digest = await sessionDigest(session, project.projectPath);
        if (digest.title) lines.push(`Latest session: "${digest.title}"`);
        const lastAsk = digest.entries.findLast((entry) => entry.role === "user");
        const lastReply = digest.entries.findLast((entry) => entry.role === "assistant");
        if (lastAsk) lines.push(`Last thing the admin asked there: ${clip(lastAsk.text, 300)}`);
        if (lastReply) lines.push(`Last thing Claude reported there: ${clip(lastReply.text, 400)}`);
      }
      return lines.join("\n");
    }),
  );
  const header = [`Snapshot taken: ${localStamp(Date.now())}`, `Projects shown: ${shown.length} of ${projects.length}, most recently active first.`];
  return [...header, "", ...blocks].join("\n\n");
}
