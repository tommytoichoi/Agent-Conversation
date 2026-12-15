import crypto from "node:crypto";

export const newId = (prefix: string): string => `${prefix}_${crypto.randomBytes(6).toString("hex")}`;

export const shortHash = (text: string): string => crypto.createHash("sha1").update(text).digest("hex").slice(0, 10);

export function slugify(text: string): string {
  const slug = text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "agent";
}

export function clip(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max).trimEnd()} […]`;
}

/** What an agent wrote in one request block, before anything about it has been checked. */
export type BlockRequest = Record<string, unknown>;

/**
 * Takes the fenced blocks with this tag out of a reply (```tag … ```), each holding one JSON object.
 * Returns the reply without them, and the objects in order. A block that is not a JSON object
 * comes back empty, so it can be reported as not understood.
 */
export function extractBlocks(text: string, tag: string): { text: string; requests: BlockRequest[] } {
  const requests: BlockRequest[] = [];
  const rest = text.replace(new RegExp("```" + tag + "[ \\t]*\\r?\\n([\\s\\S]*?)```", "g"), (_, body: string) => {
    let value: unknown;
    try {
      value = JSON.parse(body);
    } catch {
      // Left empty.
    }
    requests.push(value && typeof value === "object" && !Array.isArray(value) ? (value as BlockRequest) : {});
    return "";
  });
  return { text: requests.length ? rest.replace(/\n{3,}/g, "\n\n").trim() : text, requests };
}

export function relTime(ts: number, now = Date.now()): string {
  const minutes = Math.round((now - ts) / 60_000);
  if (minutes < 1) return "vừa xong";
  if (minutes < 60) return `${minutes} phút trước`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} giờ trước`;
  const days = Math.round(hours / 24);
  if (days < 60) return `${days} ngày trước`;
  return `${Math.round(days / 30)} tháng trước`;
}

/** Local time as "2026-12-14 13:05". */
export function localStamp(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const PALETTE = ["#3b82f6", "#8b5cf6", "#ec4899", "#f97316", "#10b981", "#06b6d4", "#eab308", "#ef4444", "#6366f1", "#14b8a6"];

export function colorFor(id: string): string {
  let sum = 0;
  for (const ch of id) sum = (sum * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[sum % PALETTE.length]!;
}
