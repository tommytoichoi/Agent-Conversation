/**
 * Passing work from the overview agent to another agent.
 *
 * Agents never start each other on their own. When the admin asks the overview agent to get
 * something done, it ends its message with a small block naming an agent, a room and the
 * request. The app takes the block out, checks it here, and posts the request in that room
 * as the admin's own, where the agent answers it once. That agent cannot pass work on, so a
 * request from the admin leads to at most MAX_HANDOFFS further turns and then stops.
 */
import { listAgents, listProjects } from "./agents.ts";
import { listRooms } from "./store.ts";
import type { Handoff, Room } from "./types.ts";
import { type BlockRequest, clip, extractBlocks, newId } from "./util.ts";

export const MAX_HANDOFFS = 3;

/** Takes the hand-off blocks out of a reply. Returns the reply without them, and the blocks in order. */
export const extractHandoffs = (text: string): { text: string; requests: BlockRequest[] } => extractBlocks(text, "hand-off");

/** What the admin calls a room: the project's name for a project's room, the group's own name otherwise. */
export function roomLabel(room: Room): string {
  if (room.kind !== "project") return room.name;
  return listProjects().find((project) => project.id === room.id)?.name ?? room.name;
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

const skipped = (summary: string, detail: string, agentId = ""): Handoff => ({ id: newId("h"), agentId, status: "skipped", summary, detail });

/**
 * Checks each request and says where it will go. Nothing is posted here.
 * `held` is why nothing may be passed on this turn, when that is the case.
 */
export function planHandoffs(requests: BlockRequest[], held?: string): Handoff[] {
  const agents = listAgents().filter((agent) => agent.kind === "role" && !agent.hidden);
  const rooms = listRooms().filter((room) => room.kind !== "dm");
  return requests.map((request, index): Handoff => {
    const handle = typeof request.to === "string" ? request.to.trim().replace(/^@/, "").toLowerCase() : "";
    const agent = agents.find((each) => each.handle === handle);
    const name = handle ? `@${handle}` : "agent";
    if (held) return skipped(`Không giao cho ${name}`, held, agent?.id);
    if (index >= MAX_HANDOFFS) return skipped(`Không giao cho ${name}`, `Mỗi tin nhắn chỉ giao tối đa ${MAX_HANDOFFS} việc.`, agent?.id);
    if (!agent) return skipped(`Không giao được cho ${name}`, handle ? `Không có agent nào tên @${handle}.` : "Yêu cầu giao việc không nêu agent nào.");

    // The request is posted with the agent's handle in front, so one written by the sender is dropped.
    const said = typeof request.message === "string" ? request.message.trim().replace(new RegExp(`^@${agent.handle}[\\s:,-]*`, "i"), "") : "";
    if (!said) return skipped(`Không giao được cho @${agent.handle}`, "Yêu cầu giao việc không có nội dung.", agent.id);

    const sits = rooms.filter((room) => room.memberIds.includes(agent.id));
    if (!sits.length) return skipped(`Không giao được cho @${agent.handle}`, `@${agent.handle} chưa ở phòng nào. Thêm nó vào phòng của project (nút "+ Thêm agent") rồi nhờ lại.`, agent.id);
    const wanted = typeof request.room === "string" ? request.room.trim() : "";
    const room = wanted ? sits.find((each) => same(roomLabel(each), wanted) || same(each.name, wanted) || each.id === wanted) : sits.length === 1 ? sits[0] : undefined;
    if (!room) {
      const where = sits.map((each) => `"${roomLabel(each)}"`).join(", ");
      return skipped(`Không giao được cho @${agent.handle}`, wanted ? `@${agent.handle} không ở phòng "${wanted}". Nó đang ở: ${where}.` : `@${agent.handle} ở nhiều phòng (${where}) mà yêu cầu không nêu phòng nào.`, agent.id);
    }
    return { id: newId("h"), agentId: agent.id, roomId: room.id, status: "sent", summary: `Đã giao cho @${agent.handle} ở phòng "${roomLabel(room)}"`, text: clip(said, 4000) };
  });
}
