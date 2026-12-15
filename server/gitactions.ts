/**
 * The git commands an agent may ask for.
 *
 * Agents never get a shell. An agent that was given the right ends its message with a small
 * block naming one of three commands; the app takes the block out of the message and runs the
 * command itself, with arguments it builds here. Nothing an agent writes is passed to a shell,
 * and nothing outside these three shapes can run:
 *
 *   commit  git add -A [-- files], then git commit -m <message> [-- files]
 *   revert  git revert --no-edit <commit>     (a new commit; history is never rewritten)
 *   push    git push <remote> HEAD:<branch>   (never forced; waits for the admin to confirm)
 */
import { execFile } from "node:child_process";
import path from "node:path";
import { forgetGit } from "./projects.ts";
import type { GitAction, Perm, Project } from "./types.ts";
import { clip, newId } from "./util.ts";

const MAX_ACTIONS = 4;

interface Ran {
  ok: boolean;
  out: string;
}

function git(cwd: string, args: string[], timeout = 30_000): Promise<Ran> {
  return new Promise((resolve) => {
    execFile(
      "git",
      // File names are taken as written, never as patterns.
      ["--literal-pathspecs", "-C", cwd, ...args],
      // Nobody is at a terminal here: a command that needs a password must fail, not wait.
      { timeout, windowsHide: true, maxBuffer: 4_000_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" } },
      (error, stdout, stderr) => resolve({ ok: !error, out: `${stdout}\n${stderr}`.trim() }),
    );
  });
}

// ------------------------------------------------------------------ reading

/** What an agent wrote in one block, before anything about it has been checked. */
export type ActionRequest = Record<string, unknown>;

const BLOCK = /```git-action[ \t]*\r?\n([\s\S]*?)```/g;

/** Takes the git-action blocks out of a reply. Returns the reply without them, and the blocks in order. */
export function extractActions(text: string): { text: string; requests: ActionRequest[] } {
  const requests: ActionRequest[] = [];
  const rest = text.replace(BLOCK, (_, body: string) => {
    let value: unknown;
    try {
      value = JSON.parse(body);
    } catch {
      // Left as an empty request: it is reported as not understood.
    }
    requests.push(value && typeof value === "object" && !Array.isArray(value) ? (value as ActionRequest) : {});
    return "";
  });
  return { text: requests.length ? rest.replace(/\n{3,}/g, "\n\n").trim() : text, requests };
}

// ----------------------------------------------------------------- commands

type Outcome = Pick<GitAction, "status" | "summary" | "detail" | "head">;

const NAMES: Record<GitAction["do"], string> = { commit: "Commit", push: "Push", revert: "Revert commit" };

const failed = (what: string, ran: Ran): Outcome => ({ status: "failed", summary: `${what} không chạy được`, detail: clip(ran.out || "git không trả về gì.", 3000) });

/** The files as paths inside the project, or a sentence on what is wrong with them. */
function cleanFiles(cwd: string, files: unknown): string[] | string {
  if (files === undefined || files === null) return [];
  if (!Array.isArray(files) || files.length > 200) return "Danh sách file không hợp lệ.";
  const out: string[] = [];
  for (const file of files) {
    if (typeof file !== "string" || !file.trim() || file.includes("\0") || path.isAbsolute(file)) return `Tên file không hợp lệ: ${JSON.stringify(file)}`;
    const relative = path.relative(cwd, path.resolve(cwd, file.trim()));
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return `File nằm ngoài project: ${file}`;
    out.push(relative.split(path.sep).join("/"));
  }
  return out;
}

async function commit(cwd: string, request: ActionRequest): Promise<Outcome> {
  const message = typeof request.message === "string" ? request.message.trim() : "";
  if (!message || message.length > 5000) return { status: "skipped", summary: "git commit: thiếu nội dung commit" };
  const files = cleanFiles(cwd, request.files);
  if (typeof files === "string") return { status: "skipped", summary: "git commit: danh sách file không dùng được", detail: files };
  const only = files.length ? ["--", ...files] : [];
  const staged = await git(cwd, ["add", "-A", ...only]);
  if (!staged.ok) return failed("git add", staged);
  // With files named, only those are committed, whatever else was staged before.
  const done = await git(cwd, ["commit", "-m", message, ...only], 120_000);
  if (!done.ok) return failed("git commit", done);
  const sha = (await git(cwd, ["rev-parse", "--short", "HEAD"])).out;
  const changed = (await git(cwd, ["show", "--name-status", "--format=", "HEAD"])).out;
  const count = changed ? changed.split("\n").length : 0;
  return { status: "done", summary: `git commit · ${sha} · ${count} file · ${clip(message.split("\n")[0]!, 120)}`, detail: clip(changed, 3000) || undefined };
}

async function revert(cwd: string, request: ActionRequest): Promise<Outcome> {
  const sha = typeof request.commit === "string" ? request.commit.trim().toLowerCase() : "";
  if (!/^[0-9a-f]{7,40}$/.test(sha)) return { status: "skipped", summary: "git revert: cần mã commit (ít nhất 7 ký tự)" };
  if (!(await git(cwd, ["rev-parse", "-q", "--verify", `${sha}^{commit}`])).ok) return { status: "skipped", summary: `git revert: không thấy commit ${sha} trong project` };
  // A revert the admin left half-done is theirs to finish; starting another would tangle the two.
  if ((await git(cwd, ["rev-parse", "-q", "--verify", "REVERT_HEAD"])).ok) return { status: "skipped", summary: "git revert: project đang có một lần revert dang dở, cần xử lý xong trước" };
  const subject = (await git(cwd, ["log", "-1", "--format=%s", sha])).out;
  const done = await git(cwd, ["revert", "--no-edit", sha], 120_000);
  if (!done.ok) {
    // A conflict leaves the revert half-applied. Put the project back the way it was.
    if ((await git(cwd, ["rev-parse", "-q", "--verify", "REVERT_HEAD"])).ok) await git(cwd, ["revert", "--abort"]);
    return failed(`git revert ${sha.slice(0, 7)}`, done);
  }
  const made = (await git(cwd, ["rev-parse", "--short", "HEAD"])).out;
  return { status: "done", summary: `git revert · commit mới ${made} đảo ngược ${sha.slice(0, 7)} (${clip(subject, 80)})` };
}

interface PushPlan {
  remote: string;
  branch: string;
  /** The branch has no upstream yet, so the push creates it on the remote. */
  fresh: boolean;
  head: string;
  count: number;
  commits: string;
}

/** Where a push from this project would go and what it would send, or a sentence on why it cannot. */
async function pushPlan(cwd: string): Promise<PushPlan | string> {
  const local = await git(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]);
  if (!local.ok || !local.out) return "HEAD không nằm trên nhánh nào, nên không biết push nhánh nào.";
  const head = await git(cwd, ["rev-parse", "HEAD"]);
  if (!head.ok) return "Project chưa có commit nào.";
  const tracked = await git(cwd, ["config", "--get", `branch.${local.out}.remote`]);
  const merge = await git(cwd, ["config", "--get", `branch.${local.out}.merge`]);
  let remote: string;
  let branch: string;
  let range: string[];
  const fresh = !(tracked.ok && merge.ok && tracked.out && tracked.out !== "." && merge.out.startsWith("refs/heads/"));
  if (fresh) {
    const remotes = (await git(cwd, ["remote"])).out.split("\n").filter(Boolean);
    const chosen = remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : undefined;
    if (!chosen) return remotes.length ? "Project có nhiều remote và nhánh này chưa theo remote nào, nên không biết push đi đâu." : "Project chưa có remote nào.";
    remote = chosen;
    branch = local.out;
    range = ["HEAD", "--not", `--remotes=${remote}`];
  } else {
    remote = tracked.out;
    branch = merge.out.slice("refs/heads/".length);
    range = [`refs/remotes/${remote}/${branch}..HEAD`];
  }
  const count = await git(cwd, ["rev-list", "--count", ...range]);
  const commits = await git(cwd, ["log", "--oneline", "-30", ...range]);
  // The remote's branch was never fetched here: the push may still be right, so let it through and show what is known.
  if (!count.ok) return { remote, branch, fresh, head: head.out, count: -1, commits: "" };
  return { remote, branch, fresh, head: head.out, count: Number(count.out), commits: commits.out };
}

async function proposePush(cwd: string): Promise<Outcome> {
  const plan = await pushPlan(cwd);
  if (typeof plan === "string") return { status: "skipped", summary: "git push: không push được", detail: plan };
  if (plan.count === 0) return { status: "skipped", summary: `git push: không có commit nào chưa có trên ${plan.remote}/${plan.branch}` };
  const amount = plan.count < 0 ? "nhánh hiện tại" : `${plan.count} commit`;
  return {
    status: "waiting",
    summary: `git push · ${amount} lên ${plan.remote}/${plan.branch}${plan.fresh ? " (nhánh mới trên remote)" : ""}`,
    detail: plan.commits ? clip(plan.commits, 3000) : undefined,
    head: plan.head,
  };
}

/** Runs a push the admin confirmed. Refuses when the branch moved since the agent asked. */
export async function runPush(project: Project, action: GitAction): Promise<Outcome> {
  const cwd = project.projectPath;
  const plan = await pushPlan(cwd);
  if (typeof plan === "string") return { status: "failed", summary: "git push không chạy được", detail: plan };
  if (action.head && plan.head !== action.head) {
    return { status: "failed", summary: "git push không chạy: nhánh đã đổi từ lúc agent đề nghị", detail: "Từ lúc đó đã có commit mới hoặc đã đổi nhánh. Nhờ agent đề nghị push lại để bạn xem đúng những gì sẽ được đẩy lên." };
  }
  const target = `HEAD:refs/heads/${plan.branch}`;
  const done = await git(cwd, plan.fresh ? ["push", "-u", plan.remote, target] : ["push", plan.remote, target], 180_000);
  forgetGit(cwd);
  if (!done.ok) return failed("git push", done);
  return { status: "done", summary: `git push · đã đẩy ${plan.count < 0 ? "nhánh" : `${plan.count} commit`} lên ${plan.remote}/${plan.branch}`, detail: clip(done.out, 3000) || undefined };
}

// ---------------------------------------------------------------- deciding

export interface GitRights {
  project: Project;
  perms: Perm[];
}

/**
 * Checks each request against what the agent may do, and runs what passes.
 *
 * `rights` holds, per project, the git commands this agent may ask for on this turn; it is
 * empty on a turn where the admin did not address the agent directly (`held` says so).
 * Commands run in the order written. After one fails, the ones behind it are not run.
 */
export async function performActions(requests: ActionRequest[], attached: Project[], rights: GitRights[], held: boolean): Promise<GitAction[]> {
  const actions: GitAction[] = [];
  let broken = false;
  for (const request of requests.slice(0, MAX_ACTIONS)) {
    const kind = request.do === "commit" || request.do === "push" || request.do === "revert" ? request.do : undefined;
    const named = typeof request.project === "string" ? request.project.trim().toLowerCase() : "";
    const project = named ? attached.find((each) => each.name.toLowerCase() === named) : attached.length === 1 ? attached[0] : undefined;
    const base = { id: newId("a"), do: kind ?? "commit", projectId: project?.id ?? "" } as const;
    const skip = (summary: string): void => void actions.push({ ...base, status: "skipped", summary });
    const label = kind ? `git ${kind}` : "Lệnh git";

    if (!kind) skip("Không hiểu yêu cầu git của agent (không phải commit, push hay revert).");
    else if (!attached.length) skip(`${label}: phòng này không gắn project nào.`);
    else if (!project) skip(`${label}: agent không nói rõ project nào trong các project của phòng.`);
    else if (held) skip(`${label}: lệnh git chỉ chạy khi bạn hỏi thẳng agent này (nhắn riêng nó trả lời, hoặc @tên).`);
    else if (!rights.find((each) => each.project.id === project.id)?.perms.includes(kind)) skip(`${label}: agent này chưa được bật quyền ${NAMES[kind]} ở project "${project.name}".`);
    else if (project.missing) skip(`${label}: thư mục của project "${project.name}" không còn trên máy.`);
    else if (broken) skip(`${label}: không chạy, vì lệnh trước nó không chạy được.`);
    else {
      const cwd = project.projectPath;
      const outcome = kind === "commit" ? await commit(cwd, request) : kind === "revert" ? await revert(cwd, request) : await proposePush(cwd);
      forgetGit(cwd);
      const where = attached.length > 1 ? `${project.name}: ` : "";
      actions.push({ ...base, ...outcome, summary: where + outcome.summary });
      if (outcome.status === "failed" || outcome.status === "skipped") broken = true;
    }
  }
  if (requests.length > MAX_ACTIONS) actions.push({ id: newId("a"), do: "commit", projectId: "", status: "skipped", summary: `Agent xin quá nhiều lệnh git trong một tin; chỉ ${MAX_ACTIONS} lệnh đầu được xét.` });
  return actions;
}
