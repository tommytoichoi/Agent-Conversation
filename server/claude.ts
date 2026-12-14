/**
 * Runs one agent turn as a headless Claude Code process and streams its reply.
 *
 * Each turn is a fresh process with no saved session, the person's own hooks, plugins,
 * CLAUDE.md and MCP servers switched off, and only the tools named here. Nothing can
 * prompt for permission: anything that would ask is denied.
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { TMP_DIR } from "./store.ts";
import { newId } from "./util.ts";

export interface TurnOptions {
  systemPrompt: string;
  prompt: string;
  cwd: string;
  /** Built-in tools the agent may use. Empty means none. What an agent can do is decided by this list. */
  tools: string[];
  /** More folders the file tools may reach, besides cwd. */
  addDirs?: string[];
  /** Let file edits inside cwd and addDirs go through. Edits anywhere else are still denied. */
  allowEdits?: boolean;
  model?: string;
  signal: AbortSignal;
  /** Text of the reply so far. Called with "" when the agent starts over after using a tool. */
  onText(text: string): void;
  onActivity(label: string): void;
}

export interface TurnResult {
  text: string;
  costUsd?: number;
  durationMs: number;
  error?: string;
  aborted?: boolean;
  /** The model that answered, as Claude Code reported it. */
  model?: string;
  /** Absolute paths of files the agent changed, taken from tool calls that succeeded. */
  editedFiles: string[];
}

const EDIT_TOOLS = /^(Edit|Write|MultiEdit|NotebookEdit)$/;

const TURN_TIMEOUT_MS = Number(process.env.AGENT_CONV_TURN_TIMEOUT_MS) || 300_000;
const MAX_PARALLEL = 3;

let claudeBin: string | undefined;

export function findClaude(): string {
  if (claudeBin) return claudeBin;
  if (process.env.CLAUDE_BIN) return (claudeBin = process.env.CLAUDE_BIN);
  const finder = process.platform === "win32" ? "where.exe" : "which";
  let found: string[] = [];
  try {
    found = execFileSync(finder, ["claude"], { encoding: "utf8", windowsHide: true }).split(/\r?\n/).filter(Boolean);
  } catch {
    // Not on PATH.
  }
  const pick = found.find((candidate) => /\.exe$/i.test(candidate)) ?? found[0];
  if (!pick) throw new Error("Không tìm thấy lệnh `claude`. Cài Claude Code, hoặc đặt biến môi trường CLAUDE_BIN trỏ tới file chạy.");
  return (claudeBin = pick);
}

// A few turns at a time, across all rooms.
let active = 0;
const waiting: Array<() => void> = [];

function acquire(signal: AbortSignal): Promise<boolean> {
  if (active < MAX_PARALLEL) {
    active += 1;
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const grant = () => {
      signal.removeEventListener("abort", cancel);
      active += 1;
      resolve(true);
    };
    const cancel = () => {
      waiting.splice(waiting.indexOf(grant), 1);
      resolve(false);
    };
    waiting.push(grant);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

function release(): void {
  active -= 1;
  waiting.shift()?.();
}

function toolLabel(name: string, input: Record<string, unknown>): string {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  if (name === "Read") return `Đọc ${path.basename(text(input.file_path))}`;
  if (name === "Grep") return `Tìm "${text(input.pattern).slice(0, 40)}"`;
  if (name === "Glob") return `Liệt kê ${text(input.pattern).slice(0, 40)}`;
  if (EDIT_TOOLS.test(name)) return `Sửa ${path.basename(text(input.file_path))}`;
  return name;
}

export async function runClaudeTurn(options: TurnOptions): Promise<TurnResult> {
  const started = Date.now();
  const edited = new Set<string>();
  let model: string | undefined;
  const done = (result: Omit<TurnResult, "durationMs" | "editedFiles" | "model">): TurnResult => ({ ...result, model, durationMs: Date.now() - started, editedFiles: [...edited] });
  if (!(await acquire(options.signal))) return done({ text: "", aborted: true });

  const promptFile = path.join(TMP_DIR, `${newId("sys")}.txt`);
  try {
    if (options.signal.aborted) return done({ text: "", aborted: true });
    fs.writeFileSync(promptFile, options.systemPrompt);
    const args = [
      "-p",
      "--output-format", "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--no-session-persistence",
      "--safe-mode",
      "--strict-mcp-config",
      "--permission-prompts", "none",
      "--system-prompt-file", promptFile,
    ];
    if (options.model) args.push("--model", options.model);
    if (options.allowEdits) args.push("--permission-mode", "acceptEdits");
    if (options.addDirs?.length) args.push("--add-dir", ...options.addDirs);
    args.push("--tools", options.tools.join(","));

    // When the server itself was started from inside Claude Code, don't let the child think it is that session.
    const env = { ...process.env };
    for (const name of ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT"]) delete env[name];

    return await new Promise<TurnResult>((resolve) => {
      const child = spawn(findClaude(), args, { cwd: options.cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      let text = "";
      let stderr = "";
      let buffer = "";
      let final: { text?: string; costUsd?: number; error?: string } | undefined;
      let rateLimited = false;
      let timedOut = false;
      let settled = false;
      /** Edit calls sent but not yet answered: tool call id -> file. */
      const editCalls = new Map<string, string>();

      const finish = (result: Omit<TurnResult, "durationMs" | "editedFiles" | "model">) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal.removeEventListener("abort", onAbort);
        resolve(done(result));
      };
      const onAbort = () => child.kill();
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, TURN_TIMEOUT_MS);
      options.signal.addEventListener("abort", onAbort, { once: true });

      const handle = (event: Record<string, any>) => {
        if (event.type === "stream_event") {
          const inner = event.event ?? {};
          if (inner.type === "message_start" && typeof inner.message?.model === "string") model = inner.message.model;
          if (inner.type === "message_start" && text) {
            // The agent used a tool and is writing again: only its last message is the reply.
            text = "";
            options.onText("");
          } else if (inner.type === "content_block_start" && inner.content_block?.type === "thinking") {
            options.onActivity("Đang nghĩ");
          } else if (inner.type === "content_block_delta" && inner.delta?.type === "text_delta") {
            text += inner.delta.text ?? "";
            options.onText(text);
          }
        } else if (event.type === "assistant") {
          for (const block of event.message?.content ?? []) {
            if (block?.type !== "tool_use") continue;
            options.onActivity(toolLabel(block.name, block.input ?? {}));
            if (EDIT_TOOLS.test(block.name) && typeof block.input?.file_path === "string") editCalls.set(block.id, block.input.file_path);
          }
        } else if (event.type === "user") {
          // A file counts as changed once its edit call comes back without an error.
          for (const block of Array.isArray(event.message?.content) ? event.message.content : []) {
            const file = block?.type === "tool_result" ? editCalls.get(block.tool_use_id) : undefined;
            if (file && !block.is_error) edited.add(file);
          }
        } else if (event.type === "rate_limit_event") {
          const status = event.rate_limit_info?.status;
          rateLimited = Boolean(status && status !== "allowed" && status !== "allowed_warning");
        } else if (event.type === "result") {
          final = {
            text: typeof event.result === "string" ? event.result : undefined,
            costUsd: typeof event.total_cost_usd === "number" ? event.total_cost_usd : undefined,
            error: event.is_error ? String(event.result || event.subtype || "lỗi không rõ") : undefined,
          };
        }
      };

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        buffer += chunk;
        let newline: number;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line) continue;
          try {
            handle(JSON.parse(line));
          } catch {
            // Not a JSON event line.
          }
        }
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderr = (stderr + chunk).slice(-2000);
      });
      child.on("error", (error) => finish({ text, error: `Không chạy được claude: ${error.message}` }));
      child.on("close", (code) => {
        if (options.signal.aborted) return finish({ text, aborted: true, costUsd: final?.costUsd });
        if (timedOut) return finish({ text, error: `Quá ${Math.round(TURN_TIMEOUT_MS / 1000)} giây mà chưa trả lời xong nên đã dừng.` });
        if (final?.error) return finish({ text, costUsd: final.costUsd, error: rateLimited ? `Hết hạn mức Claude: ${final.error}` : final.error });
        if (final) return finish({ text: final.text?.trim() || text.trim(), costUsd: final.costUsd });
        finish({ text, error: stderr.trim() || `claude thoát với mã ${code} mà không trả kết quả.` });
      });
      child.stdin.on("error", () => {
        // The process went away before reading its input; "close" reports why.
      });
      child.stdin.end(options.prompt);
    });
  } finally {
    fs.rmSync(promptFile, { force: true });
    release();
  }
}
