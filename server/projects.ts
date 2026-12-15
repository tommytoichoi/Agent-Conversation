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
    // These run in the background while the admin may be using git there: never take the index lock.
    execFile("git", ["--no-optional-locks", "-C", cwd, ...args], { timeout: 6000, windowsHide: true, maxBuffer: 4_000_000 }, (error, stdout) => {
      // Leading spaces are kept: in a status line they are part of the two-letter state.
      resolve(error ? undefined : stdout.trimEnd());
    });
  });
}

interface GitInfo {
  branch?: string;
  lastCommitAt?: number;
  lastSubject?: string;
  /** Commits not yet on the branch's upstream. Unknown when the branch has no upstream. */
  ahead?: number;
  commits: string[];
  changes: string[];
}

const gitCache = new Map<string, { at: number; info: GitInfo | undefined }>();

/** Reads the "## main...origin/main [ahead 2]" line that opens `git status --porcelain --branch`. */
function parseHead(line: string): Pick<GitInfo, "branch" | "ahead"> {
  const text = line.replace(/^## /, "");
  const unborn = /^(?:No commits yet on|Initial commit on) (.+)$/.exec(text);
  if (unborn) return { branch: unborn[1] };
  if (text.startsWith("HEAD (no branch)")) return {};
  // A branch name cannot hold "..", so the first "..." is where the upstream's name starts.
  const split = text.indexOf("...");
  if (split < 0) return { branch: text || undefined };
  const tracking = /\[([^\]]*)\]$/.exec(text)?.[1] ?? "";
  if (tracking === "gone") return { branch: text.slice(0, split) };
  return { branch: text.slice(0, split), ahead: Number(/ahead (\d+)/.exec(tracking)?.[1] ?? 0) };
}

async function gitInfo(projectPath: string): Promise<GitInfo | undefined> {
  const cached = gitCache.get(projectPath);
  if (cached && Date.now() - cached.at < 15_000) return cached.info;
  // Starting git is the slow part, half a second each time on Windows, so everything comes from two runs.
  const [status, log] = await Promise.all([
    git(projectPath, ["status", "--porcelain", "--branch"]),
    git(projectPath, ["log", "-12", "--date=format:%Y-%m-%d %H:%M", "--pretty=format:%ct%x1f%s%x1f%h | %ad | %an | %s"]),
  ]);
  let info: GitInfo | undefined;
  // No answer from status: not a work tree, or git is not installed.
  if (status !== undefined) {
    const [head = "", ...changes] = status.split("\n");
    const commits = log ? log.split("\n").map((line) => line.split("\x1f")) : [];
    info = {
      ...parseHead(head),
      lastCommitAt: commits[0] ? Number(commits[0][0]) * 1000 : undefined,
      lastSubject: commits[0]?.[1] || undefined,
      commits: commits.map((fields) => fields[2] ?? ""),
      changes: changes.filter(Boolean),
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

/** Only the git state of a project, for an agent that may ask for git commands there but gets no session log. */
export async function gitSnapshot(project: ProjectInfo): Promise<string> {
  return [`Project: ${project.name}`, `Path: ${project.projectPath}`, `Git state read: ${localStamp(Date.now())}`, ...renderGit(await gitInfo(project.projectPath), 12, 60)].join("\n");
}

/** Forgets what was read about a project's git state, after a command changed it. */
export function forgetGit(projectPath: string): void {
  gitCache.delete(projectPath);
}

/** A short status line-up of every project, for the agent that answers across all of them. */
export async function overviewSnapshot(projects: Array<ProjectInfo & { name: string }>): Promise<string> {
  const shown = projects.slice(0, 14);
  const blocks = await Promise.all(
    shown.map(async (project) => {
      const lines = [`### ${project.name}`, `Path: ${project.projectPath}`];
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

// ---------------------------------------------------------------------- board

interface Said {
  text: string;
  at: number;
}

/** One project's state as the board shows it: read from git and the session log, no agent involved. */
export interface ProjectStatus {
  id: string;
  lastActivity: number;
  missing: boolean;
  /** Absent when the folder is gone or is not a git repository. */
  git?: { branch?: string; lastCommitAt?: number; lastCommit?: string; ahead?: number; changeCount: number; changes: string[] };
  /** The latest session a person drove. */
  session?: { title?: string; at: number; lastAsk?: Said; lastReply?: Said };
}

/** A slash command on its own says nothing about what the admin was after. */
const BARE_COMMAND = /^\/[\w:.-]+$/;

async function projectStatus(project: ProjectInfo): Promise<ProjectStatus> {
  const status: ProjectStatus = { id: project.id, lastActivity: project.lastActivity, missing: project.missing };
  try {
    const info = project.missing ? undefined : await gitInfo(project.projectPath);
    if (info) {
      status.git = {
        branch: info.branch,
        lastCommitAt: info.lastCommitAt,
        lastCommit: info.lastSubject && clip(info.lastSubject, 160),
        ahead: info.ahead,
        changeCount: info.changes.length,
        changes: info.changes.slice(0, 40),
      };
    }
    const session = pickSessions(project, 1)[0];
    if (session) {
      const digest = await sessionDigest(session, project.projectPath);
      const said = (entry: Entry | undefined, max: number): Said | undefined => entry && { text: clip(entry.text, max), at: entry.at };
      status.session = {
        title: digest.title,
        at: session.mtime,
        lastAsk: said(digest.entries.findLast((entry) => entry.role === "user" && !BARE_COMMAND.test(entry.text)), 500),
        lastReply: said(digest.entries.findLast((entry) => entry.role === "assistant"), 900),
      };
    }
  } catch {
    // A session file that went away mid-read: show what was gathered so far.
  }
  return status;
}

/** The status of each project given, a few at a time so a long list does not start dozens of git processes at once. */
export async function boardStatus(projects: ProjectInfo[]): Promise<ProjectStatus[]> {
  const out = new Array<ProjectStatus>(projects.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < projects.length) {
      const index = next++;
      out[index] = await projectStatus(projects[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, projects.length) }, worker));
  return out;
}
