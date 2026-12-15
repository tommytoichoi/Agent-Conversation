// Agent Conversation: the chat UI. No build step, no dependencies.

const state = {
  userName: "Admin",
  defaultModel: "",
  models: [], // the choices in the model picker
  agents: [],
  projects: [],
  rooms: [],
  maxRounds: 5,
  view: "room", // "room", "agents" or "board"
  roomId: null,
  agentId: null, // the agent open on the Agents page
  messages: new Map(), // roomId -> Message[]
  live: new Map(), // roomId -> turn being written right now
  showHidden: false,
  savedAt: 0,
  openExceptions: new Set(), // "agentId:projectId" rows the admin opened but has not changed yet
  board: null, // { at, byId } — each project's status as last read from git and the session logs
  boardBusy: false,
  boardError: "",
  boardFilter: "all", // "all" or "open": only projects with work not yet committed or pushed
  boardOpen: new Set(), // "projectId:part" pieces of a card the admin unfolded
  busyActions: new Set(), // git commands the admin answered and the server is still running
};

/** What an agent can be allowed to do in a project. The ones marked git are commands the app runs when the agent asks. */
const PERMS = [
  { id: "read", name: "Đọc file", short: "ĐỌC", desc: "Mở và đọc nội dung file trong project." },
  { id: "search", name: "Tìm trong code", short: "TÌM", desc: "Tìm file theo tên và tìm chữ trong code." },
  { id: "progress", name: "Xem tiến độ", short: "TIẾN ĐỘ", desc: "Mỗi lượt nhận trạng thái git và nhật ký Claude Code của project." },
  { id: "edit", name: "Sửa và tạo file", short: "SỬA", desc: "Chỉ khi bạn hỏi thẳng agent này. Không chạy được lệnh." },
  { id: "commit", name: "Commit", short: "COMMIT", desc: "git add rồi git commit những file agent nêu ra.", git: true },
  { id: "push", name: "Push", short: "PUSH", desc: "git push nhánh hiện tại, không bao giờ force. Lần nào cũng chờ bạn bấm đồng ý.", git: true },
  { id: "revert", name: "Revert commit", short: "REVERT", desc: "git revert: thêm một commit đảo ngược commit được chỉ ra.", git: true },
];

const hasGit = (perms) => PERMS.some((perm) => perm.git && perms.includes(perm.id));

// ------------------------------------------------------------------ helpers

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "html") el.innerHTML = value;
    else if (key === "style") el.style.cssText = value;
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key in el) el[key] = value;
    else el.setAttribute(key, value);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid);
  return el;
}

async function api(method, url, body) {
  const response = await fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error ?? `Lỗi ${response.status}`);
  return data;
}

const agentById = (id) => state.agents.find((agent) => agent.id === id);
const projectById = (id) => state.projects.find((project) => project.id === id);
const roomById = (id) => state.rooms.find((room) => room.id === id);
const currentRoom = () => roomById(state.roomId);
const membersOf = (room) => room.memberIds.map(agentById).filter(Boolean);
const projectsOf = (room) => (room.projectIds ?? []).map(projectById).filter(Boolean);

function initials(name) {
  const words = name.split(/[\s\-_./]+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : name.slice(0, 2);
  return letters.toUpperCase();
}

function avatar(agent, size) {
  const cls = `avatar${size ? ` ${size}` : ""}`;
  if (!agent) return h("div", { class: cls, style: "background: var(--ink3)" }, "?");
  return h("div", { class: cls, style: `background:${agent.color}`, title: `${agent.name} (@${agent.handle})` }, initials(agent.name));
}

/** Projects and groups get a square mark, so they never read as someone who speaks. */
const pico = (name) => h("div", { class: "pico" }, initials(name));

function relTime(ts) {
  const minutes = Math.round((Date.now() - ts) / 60000);
  if (minutes < 1) return "vừa xong";
  if (minutes < 60) return `${minutes} phút trước`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} giờ trước`;
  const days = Math.round(hours / 24);
  return days < 60 ? `${days} ngày trước` : `${Math.round(days / 30)} tháng trước`;
}

/** Markdown flattened to one run of words, for previews. Only the marks go: names_like_this and a > b stay as written. */
const plain = (text) => text.replace(/^\s*(?:#{1,6}|>)\s+/gm, "").replace(/\*\*|`+/g, "").replace(/\s+/g, " ").trim();

const clock = (ts) => new Date(ts).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });

/** "claude-sonnet-5-5" -> "Sonnet 5.5". Ids outside the list lose only the prefix and the date. */
function modelLabel(id) {
  if (!id) return "mặc định của Claude Code";
  return state.models.find((model) => model.id === id)?.name ?? id.replace(/^claude-/, "").replace(/-\d{8}$/, "");
}

/** The same, for tight spots: with no model set anywhere it just says "default". */
const modelShort = (id) => (id ? modelLabel(id) : "mặc định");

/** The model an agent's next turn will use: its own, else the app-wide default. */
const effectiveModel = (agent) => agent?.model || state.defaultModel;

/** What an agent may do in one project: its defaults, adjusted by that project's exception. Mirrors the server. */
function permsIn(agent, project) {
  const exception = project.exceptions?.[agent.id];
  if (!exception) return agent.perms;
  const removed = new Set(exception.remove);
  if (removed.has("read")) removed.add("edit");
  const set = new Set([...agent.perms.filter((perm) => !removed.has(perm)), ...exception.add]);
  if (set.has("edit")) set.add("read");
  return PERMS.map((perm) => perm.id).filter((id) => set.has(id));
}

/** A permission list with one entry flipped. Changing files needs opening them, so the two move together. */
function flipped(perms, id) {
  const set = new Set(perms);
  if (set.has(id)) {
    set.delete(id);
    if (id === "read") set.delete("edit");
  } else {
    set.add(id);
    if (id === "edit") set.add("read");
  }
  return PERMS.map((perm) => perm.id).filter((each) => set.has(each));
}

/** Runs a change that is saved as soon as it is made, then redraws from what the server now holds. */
async function save(task) {
  try {
    await task();
    state.savedAt = Date.now();
  } catch (error) {
    alert(error.message);
  }
  await loadState();
}

// -------------------------------------------------------------------- theme

const darkMedia = matchMedia("(prefers-color-scheme: dark)");
const themeChoice = () => localStorage.getItem("theme") ?? "auto";

function applyTheme() {
  const choice = themeChoice();
  document.documentElement.dataset.theme = (choice === "auto" ? darkMedia.matches : choice === "dark") ? "dark" : "light";
}

darkMedia.addEventListener("change", applyTheme);

// ----------------------------------------------------------------- markdown

const escapeHtml = (text) => text.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

/** Inline formatting on text that is already HTML-escaped. */
function inline(text) {
  const codes = [];
  let out = text.replace(/`([^`\n]+)`/g, (_, code) => `\u0000${codes.push(code) - 1}\u0000`);
  out = out
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\s][^*\n]*)\*(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|[\s(])@([a-z0-9][a-z0-9-]*)/g, '$1<span class="mention">@$2</span>');
  return out.replace(/\u0000(\d+)\u0000/g, (_, index) => `<code>${codes[index]}</code>`);
}

const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+/;
const tableCells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => inline(escapeHtml(cell.trim())));

function markdown(source) {
  const lines = source.replace(/\r/g, "").split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      const code = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
    } else if (!line.trim()) {
      i++;
    } else if (/^#{1,6}\s+/.test(line)) {
      out.push(`<h4>${inline(escapeHtml(line.replace(/^#{1,6}\s+/, "")))}</h4>`);
      i++;
    } else if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? "")) {
      const head = tableCells(line).map((cell) => `<th>${cell}</th>`).join("");
      const rows = [];
      for (i += 2; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) {
        rows.push(`<tr>${tableCells(lines[i]).map((cell) => `<td>${cell}</td>`).join("")}</tr>`);
      }
      out.push(`<table><thead><tr>${head}</tr></thead><tbody>${rows.join("")}</tbody></table>`);
    } else if (LIST_ITEM.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items = [];
      for (; i < lines.length && LIST_ITEM.test(lines[i]); i++) items.push(`<li>${inline(escapeHtml(lines[i].replace(LIST_ITEM, "")))}</li>`);
      out.push(ordered ? `<ol>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`);
    } else if (/^>\s?/.test(line)) {
      const quote = [];
      for (; i < lines.length && /^>\s?/.test(lines[i]); i++) quote.push(inline(escapeHtml(lines[i].replace(/^>\s?/, ""))));
      out.push(`<blockquote>${quote.join("<br>")}</blockquote>`);
    } else {
      const para = [];
      for (; i < lines.length && lines[i].trim() && !/^\s*```/.test(lines[i]) && !/^#{1,6}\s+/.test(lines[i]) && !LIST_ITEM.test(lines[i]) && !/^>\s?/.test(lines[i]); i++) {
        para.push(inline(escapeHtml(lines[i])));
      }
      out.push(`<p>${para.join("<br>")}</p>`);
    }
  }
  return out.join("");
}

// ------------------------------------------------------------------ popover

const sidebar = document.getElementById("sidebar");
const main = document.getElementById("main");
const modalRoot = document.getElementById("modal-root");

let closePopover = () => {};

/** A small menu under the control that opened it. Closes on a choice, a click elsewhere, or Escape. */
function popover(anchor, build) {
  closePopover();
  const close = () => {
    pop.remove();
    anchor.removeAttribute("aria-expanded");
    document.removeEventListener("mousedown", outside, true);
    document.removeEventListener("keydown", onKey, true);
    closePopover = () => {};
  };
  const outside = (event) => !pop.contains(event.target) && close();
  const onKey = (event) => {
    if (event.key !== "Escape") return;
    close();
    anchor.focus();
  };
  const pop = h("div", { class: "pop", role: "menu" }, build(close));
  document.body.append(pop);
  anchor.setAttribute("aria-expanded", "true");
  const box = anchor.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(box.left, innerWidth - pop.offsetWidth - 12))}px`;
  pop.style.top = `${Math.min(box.bottom + 6, innerHeight - pop.offsetHeight - 12)}px`;
  document.addEventListener("mousedown", outside, true);
  document.addEventListener("keydown", onKey, true);
  closePopover = close;
  pop.querySelector("button")?.focus();
}

const menuItem = (label, onPick, extra) => h("button", { class: `row${extra?.danger ? " danger" : ""}`, role: "menuitem", onclick: onPick }, extra?.lead, h("div", { class: "row-text" }, h("div", { class: "row-name" }, label), extra?.sub && h("div", { class: "row-sub" }, extra.sub)));

// ------------------------------------------------------------------ sidebar

function projectRow(project) {
  const room = roomById(project.id);
  // Before a project's room is first opened it will start with the progress reporter.
  const members = room ? membersOf(room) : state.agents.filter((agent) => agent.id === "r_tiendo" && !agent.hidden);
  return h(
    "button",
    {
      class: `row${state.view === "room" && state.roomId === project.id ? " active" : ""}${project.hidden ? " dim" : ""}`,
      title: project.projectPath,
      onclick: () => openProject(project.id),
    },
    pico(project.name),
    h("div", { class: "row-text" }, h("div", { class: "row-name" }, project.name), h("div", { class: "row-sub" }, project.missing ? "Thư mục không còn" : `Hoạt động ${relTime(project.lastActivity)}`)),
    room?.running
      ? h("span", { class: "pulse", title: "Đang trả lời" })
      : h("div", { class: "stack" }, members.slice(0, 3).map((agent) => avatar(agent, "sm")), members.length > 3 && h("span", { class: "more" }, `+${members.length - 3}`)),
  );
}

function roomRow(room, lead, name, sub) {
  return h(
    "button",
    { class: `row${state.view === "room" && state.roomId === room.id ? " active" : ""}`, onclick: () => openRoom(room.id) },
    lead,
    h("div", { class: "row-text" }, h("div", { class: "row-name" }, name), h("div", { class: "row-sub" }, sub)),
    room.running && h("span", { class: "pulse", title: "Đang trả lời" }),
  );
}

function renderSidebar() {
  const keepScroll = sidebar.querySelector(".side-scroll")?.scrollTop ?? 0;
  const overview = state.agents.find((agent) => agent.kind === "overview");
  const projects = state.projects.filter((project) => state.showHidden || !project.hidden);
  const hiddenCount = state.projects.filter((project) => project.hidden).length;
  const groups = state.rooms.filter((room) => room.kind === "group").sort((a, b) => b.lastAt - a.lastAt);
  // Direct chats with role agents are started from the Agents page; they are listed here once they hold something.
  const directs = state.rooms.filter((room) => room.kind === "dm" && room.memberIds[0] !== overview?.id && agentById(room.memberIds[0]) && (room.lastText || room.id === state.roomId));
  const overviewRoom = overview && roomById(`dm_${overview.id}`);

  const scroll = h(
    "div",
    { class: "side-scroll" },
    h(
      "button",
      { class: `row${state.view === "board" ? " active" : ""}`, onclick: () => openBoard() },
      h("div", { class: "pico" }, "▤"),
      h("div", { class: "row-text" }, h("div", { class: "row-name" }, "Bảng tiến độ"), h("div", { class: "row-sub" }, "Xem ngay, không gọi agent")),
    ),
    overview &&
      h(
        "button",
        { class: `row${state.view === "room" && state.roomId === `dm_${overview.id}` ? " active" : ""}`, onclick: () => openAgent(overview.id) },
        avatar(overview),
        h("div", { class: "row-text" }, h("div", { class: "row-name" }, overview.name), h("div", { class: "row-sub" }, overview.tagline)),
        overviewRoom?.running && h("span", { class: "pulse", title: "Đang trả lời" }),
      ),
    h("div", { class: "side-label" }, "Project", h("button", { class: "icon-btn", title: "Quét lại danh sách project", "aria-label": "Quét lại danh sách project", onclick: () => loadState(true) }, "↻")),
    projects.length ? projects.map(projectRow) : h("div", { class: "side-empty" }, "Chưa thấy project nào dùng Claude Code."),
    h("div", { class: "side-label" }, "Group", h("button", { class: "icon-btn", title: "Tạo group", "aria-label": "Tạo group", onclick: () => groupModal() }, "+")),
    groups.length ? groups.map((room) => roomRow(room, pico(room.name), room.name, room.lastText || `${room.memberIds.length} agent`)) : h("div", { class: "side-empty" }, "Chưa có group nào."),
    directs.length > 0 && h("div", { class: "side-label" }, "Nhắn riêng"),
    directs.map((room) => {
      const agent = agentById(room.memberIds[0]);
      return roomRow(room, avatar(agent), agent.name, room.lastText || agent.tagline);
    }),
  );

  const theme = themeChoice();
  const themeButton = (value, label) =>
    h(
      "button",
      {
        "aria-pressed": String(theme === value),
        onclick: () => {
          localStorage.setItem("theme", value);
          applyTheme();
          renderSidebar();
        },
      },
      label,
    );

  sidebar.replaceChildren(
    h("div", { class: "side-head" }, h("h1", null, "Agent Conversation")),
    scroll,
    h(
      "div",
      { class: "side-foot" },
      h(
        "button",
        { class: `row${state.view === "agents" ? " active" : ""}`, onclick: () => openAgents() },
        h("div", { class: "pico" }, String(state.agents.length)),
        h("div", { class: "row-text" }, h("div", { class: "row-name" }, "Agents"), h("div", { class: "row-sub" }, "Quyền, model, vai trò")),
      ),
      h("div", { class: "seg mini", role: "group", "aria-label": "Giao diện sáng hay tối" }, themeButton("light", "Sáng"), themeButton("dark", "Tối"), themeButton("auto", "Theo máy")),
      h(
        "div",
        { class: "meta" },
        hiddenCount > 0 &&
          h(
            "label",
            { class: "check" },
            h("input", {
              type: "checkbox",
              checked: state.showHidden,
              onchange: (event) => {
                state.showHidden = event.target.checked;
                renderSidebar();
                if (state.view === "board") loadBoard();
              },
            }),
            `Hiện ${hiddenCount} project đang ẩn`,
          ),
        h("button", { class: "link", onclick: renameUser, title: "Đổi tên agent dùng để gọi bạn" }, `Bạn là: ${state.userName}`),
      ),
    ),
  );
  scroll.scrollTop = keepScroll;
}

async function renameUser() {
  const name = prompt("Agent gọi bạn bằng tên gì?", state.userName)?.trim();
  if (name) await api("PATCH", "/api/config", { userName: name });
}

// --------------------------------------------------------------------- chat

async function openAgent(agentId) {
  const room = await api("POST", "/api/dm", { agentId });
  if (!roomById(room.id)) state.rooms.push(room);
  await openRoom(room.id);
}

async function openProject(projectId) {
  const room = await api("POST", "/api/project-room", { projectId });
  if (!roomById(room.id)) state.rooms.push(room);
  await openRoom(room.id);
}

async function openRoom(roomId) {
  closePopover();
  state.view = "room";
  state.roomId = roomId;
  localStorage.setItem("roomId", roomId);
  history.replaceState(null, "", `#${roomId}`);
  if (!state.messages.has(roomId)) state.messages.set(roomId, await api("GET", `/api/rooms/${roomId}/messages`));
  renderSidebar();
  renderChat();
  main.querySelector("textarea")?.focus();
}

async function send(text) {
  const room = currentRoom();
  if (!room || !text.trim()) return;
  try {
    await api("POST", `/api/rooms/${room.id}/messages`, { text });
  } catch (error) {
    alert(error.message);
  }
}

const act = (path, body) => api("POST", `/api/rooms/${state.roomId}/${path}`, body ?? {}).catch((error) => alert(error.message));
const setMembers = (room, memberIds) => save(() => api("PATCH", `/api/rooms/${room.id}`, { memberIds }));

function chatHeader(room) {
  const members = membersOf(room);
  const actions = [];
  let mark, title, sub;

  if (room.running) actions.push(h("button", { class: "btn small danger", onclick: () => act("stop") }, "Dừng"));

  if (room.kind === "group") {
    const projects = projectsOf(room);
    mark = pico(room.name);
    title = room.name;
    sub = projects.length ? `Project: ${projects.map((project) => project.name).join(", ")}` : "Chưa gắn project nào, nên agent ở đây không đọc được code";
    const setRounds = (rounds) => api("PATCH", `/api/rooms/${room.id}`, { rounds }).catch((error) => alert(error.message));
    actions.push(
      h(
        "div",
        { class: "stepper optional", title: "Mỗi agent nói mấy lượt cho một tin nhắn của bạn" },
        "Vòng",
        h("button", { class: "icon-btn", "aria-label": "Bớt một vòng", disabled: room.rounds <= 1, onclick: () => setRounds(room.rounds - 1) }, "−"),
        h("b", null, String(room.rounds)),
        h("button", { class: "icon-btn", "aria-label": "Thêm một vòng", disabled: room.rounds >= state.maxRounds, onclick: () => setRounds(room.rounds + 1) }, "+"),
      ),
      h("button", { class: "btn small", title: "Cho cả group nói thêm một vòng", onclick: () => act("continue") }, "Thêm vòng"),
      h("button", { class: "btn small", title: "Nhờ Thư Ký tổng kết cuộc thảo luận", onclick: () => act("conclude") }, "Chốt"),
      h("button", { class: "btn small", onclick: () => groupModal(room) }, "Sửa"),
    );
  } else if (room.kind === "project") {
    const project = projectById(room.id);
    mark = pico(room.name);
    title = room.name;
    sub = project ? `${project.projectPath} · hoạt động ${relTime(project.lastActivity)}` : "Project này không còn trong danh sách";
    if (members.length > 1) {
      actions.push(
        h("button", { class: "btn small", title: "Mỗi agent trong phòng nói một lượt về những gì đã trao đổi", onclick: () => act("continue") }, "Hỏi cả phòng"),
        h("button", { class: "btn small optional", title: "Nhờ Thư Ký tổng kết cuộc trao đổi", onclick: () => act("conclude") }, "Chốt"),
      );
    }
    if (project) actions.push(h("button", { class: "btn small", onclick: () => projectModal(project) }, "Sửa"));
  } else {
    const agent = members[0];
    mark = avatar(agent);
    title = agent?.name ?? room.name;
    sub = agent ? `@${agent.handle} · ${agent.tagline} · ${modelLabel(effectiveModel(agent))}` : "Agent này đã bị xoá";
    actions.push(h("button", { class: "btn small optional", onclick: () => clearHistory(room) }, "Xoá lịch sử"));
    if (agent) actions.push(h("button", { class: "btn small", onclick: () => openAgents(agent.id) }, agent.kind === "role" ? "Quyền và model" : "Model"));
  }

  return h("div", { class: "chat-head" }, mark, h("div", { class: "chat-title" }, h("div", { class: "name" }, title), h("div", { class: "sub", title: sub }, sub)), h("div", { class: "head-actions" }, actions));
}

/** Who is in the room. This is where agents are added to a project and taken out again. */
function memberStrip(room) {
  if (room.kind === "dm") return null;
  const members = membersOf(room);
  const projects = projectsOf(room);

  const chips = members.map((agent, index) => {
    const lead = room.kind === "project" && index === 0;
    const canEdit = agent.kind === "role" && projects.some((project) => permsIn(agent, project).includes("edit"));
    const canGit = agent.kind === "role" && projects.some((project) => hasGit(permsIn(agent, project)));
    const open = (event) =>
      popover(event.currentTarget, (close) => [
        room.kind === "project" &&
          !lead &&
          menuItem("Đặt làm người trả lời chính", () => (close(), setMembers(room, [agent.id, ...room.memberIds.filter((id) => id !== agent.id)])), { sub: "Tin nhắn thường sẽ do agent này trả lời" }),
        menuItem(agent.kind === "role" ? "Quyền và model" : "Model", () => (close(), openAgents(agent.id)), { sub: "Mở trang Agents" }),
        menuItem("Bỏ khỏi phòng", () => (close(), setMembers(room, room.memberIds.filter((id) => id !== agent.id))), { danger: true }),
      ]);
    return h(
      "button",
      { class: "member", "aria-haspopup": "menu", title: `${agent.name} (@${agent.handle}) · ${agent.tagline}`, onclick: open },
      avatar(agent, "sm"),
      h("span", { class: "m-name" }, agent.name),
      lead && members.length > 1 && h("span", { class: "m-tag" }, "trả lời chính"),
      h("span", { class: "m-meta" }, modelShort(effectiveModel(agent))),
      canEdit && h("span", { class: "m-edit", title: "Được sửa file ở đây khi bạn hỏi thẳng agent này" }, "sửa file"),
      canGit && h("span", { class: "m-edit", title: "Được nhờ app chạy lệnh git ở đây khi bạn hỏi thẳng agent này" }, "git"),
    );
  });

  const add = (event) =>
    popover(event.currentTarget, (close) => {
      const rest = state.agents.filter((agent) => !agent.hidden && !room.memberIds.includes(agent.id));
      return [
        rest.map((agent) => menuItem(agent.name, () => (close(), setMembers(room, [...room.memberIds, agent.id])), { lead: avatar(agent, "sm"), sub: agent.tagline })),
        !rest.length && h("div", { class: "pop-note" }, "Mọi agent đã ở trong phòng này."),
        menuItem("Tạo agent mới", () => (close(), agentModal()), { sub: "Mở trang Agents" }),
      ];
    });

  return h(
    "div",
    { class: "members" },
    chips,
    !members.length && h("span", { class: "empty" }, "Phòng chưa có agent nào."),
    h("button", { class: "btn small", "aria-haspopup": "menu", onclick: add }, "+ Thêm agent"),
  );
}

const chatTop = (room) => h("div", { class: "chat-top" }, chatHeader(room), memberStrip(room));

function messageEl(message, live) {
  if (message.author === "user") {
    // A request the admin had another agent pass on is theirs, and says who carried it.
    const via = message.via && `${clock(message.at)} · giao qua ${agentById(message.via)?.name ?? "agent đã xoá"}`;
    return h("div", { class: "msg me" }, h("div", { class: "msg-body" }, h("div", { class: "msg-meta" }, via || clock(message.at)), h("div", { class: "bubble", html: inline(escapeHtml(message.text)) })));
  }
  const agent = agentById(message.author);
  const meta = [h("span", { class: "who" }, agent?.name ?? "Agent đã xoá")];
  if (message.kind === "summary") meta.push(h("span", { class: "tag" }, "Tổng kết"));
  if (message.rounds > 1) meta.push(h("span", { class: "tag" }, `vòng ${message.round}/${message.rounds}`));
  if (!live) {
    const details = [clock(message.at)];
    if (message.durationMs) details.push(`${Math.round(message.durationMs / 1000)} giây`);
    if (message.model) details.push(modelLabel(message.model));
    if (message.stopped) details.push("đã dừng giữa chừng");
    meta.push(h("span", null, details.join(" · ")));
  }
  const body = [h("div", { class: "msg-meta" }, meta)];
  if (message.text) body.push(h("div", { class: `bubble${live ? " caret" : ""}`, html: markdown(message.text) }));
  if (live && (message.activity || !message.text)) body.push(h("div", { class: "activity" }, h("span", { class: "pulse" }), message.activity || "Đang viết"));
  if (message.editedFiles?.length) body.push(h("div", { class: "edited", title: "Xem lại bằng git diff trong project" }, "ĐÃ SỬA: ", message.editedFiles.join(", ")));
  for (const action of message.actions ?? []) body.push(actionEl(message, action));
  for (const handoff of message.handoffs ?? []) body.push(handoffEl(handoff));
  if (message.error) body.push(h("div", { class: "error" }, message.error));
  return h("div", { class: `msg${message.kind === "summary" ? " summary" : ""}`, "data-id": message.id }, avatar(agent), h("div", { class: "msg-body" }, body));
}

const ACTION_LABEL = { done: "ĐÃ CHẠY", failed: "LỖI", waiting: "CHỜ BẠN", declined: "ĐÃ BỎ", skipped: "KHÔNG CHẠY" };

/** A git command an agent asked for: what ran, what failed, or a push waiting for a yes. */
function actionEl(message, action) {
  const busy = state.busyActions.has(action.id);
  const decide = (approve) => async () => {
    state.busyActions.add(action.id);
    renderMessages();
    try {
      await api("POST", `/api/rooms/${message.roomId}/actions`, { messageId: message.id, actionId: action.id, approve });
    } catch (error) {
      alert(error.message);
    }
    state.busyActions.delete(action.id);
    renderMessages();
  };
  return h(
    "div",
    { class: `gitact ${action.status}`, "data-action": action.id },
    h("div", { class: "ga-head" }, h("span", { class: "label" }, ACTION_LABEL[action.status] ?? action.status), h("span", { class: "ga-sum" }, action.summary)),
    action.detail && h("pre", { class: "ga-detail" }, action.detail),
    action.status === "waiting" &&
      h(
        "div",
        { class: "ga-actions" },
        h("button", { class: "btn small primary", disabled: busy, onclick: decide(true) }, busy ? "Đang push…" : "Push"),
        h("button", { class: "btn small", disabled: busy, onclick: decide(false) }, "Bỏ"),
      ),
  );
}

const HANDOFF_LABEL = { sent: "ĐÃ GIAO", answered: "ĐÃ TRẢ LỜI", failed: "LỖI", skipped: "KHÔNG GIAO" };

/** Work passed to another agent: what was asked, and the answer once it is in, with any push still to confirm. */
function handoffEl(handoff) {
  const reply = handoff.reply;
  // A push asked for in the answer is confirmed against the message it belongs to, in the other room.
  const answer = reply && { id: reply.messageId, roomId: handoff.roomId };
  const room = handoff.roomId && roomById(handoff.roomId);
  return h(
    "div",
    { class: `gitact handoff ${handoff.status}`, "data-handoff": handoff.id },
    h("div", { class: "ga-head" }, h("span", { class: "label" }, HANDOFF_LABEL[handoff.status] ?? handoff.status), h("span", { class: "ga-sum" }, handoff.summary)),
    handoff.detail && h("div", { class: "ho-why" }, handoff.detail),
    handoff.text && h("div", { class: "ho-ask" }, handoff.text),
    handoff.status === "sent" && h("div", { class: "activity" }, h("span", { class: "pulse" }), "Đang chờ trả lời"),
    reply?.text && h("div", { class: "ho-reply", html: markdown(reply.text) }),
    reply?.editedFiles?.length && h("div", { class: "edited" }, "ĐÃ SỬA: ", reply.editedFiles.join(", ")),
    ...(reply?.actions ?? []).map((action) => actionEl(answer, action)),
    reply?.error && h("div", { class: "error" }, reply.error),
    room && h("div", { class: "ga-actions" }, h("button", { class: "btn small", onclick: () => openRoom(room.id) }, "Mở phòng đó")),
  );
}

function emptyHint(room) {
  const members = membersOf(room);
  const ideas = (list) => h("div", { class: "chips" }, list.map((idea) => h("button", { class: "btn small", onclick: () => send(idea) }, idea)));
  if (room.kind === "group") {
    return h("div", { class: "hint" }, "Gửi đề bài để bắt đầu. Mỗi agent sẽ lần lượt nói, đủ số vòng thì dừng và chờ bạn.", h("br"), "Gõ @ để hỏi riêng một agent.");
  }
  if (room.kind === "project") {
    if (!members.length) return h("div", { class: "hint" }, "Phòng này chưa có agent nào. Bấm “+ Thêm agent” ở trên để đưa một agent vào.");
    return h(
      "div",
      { class: "hint" },
      `Hỏi về project này, ${members[0].name} sẽ trả lời.`,
      members.length > 1 && [h("br"), "Gõ @ để hỏi agent khác trong phòng."],
      ideas(["Tiến độ tới đâu rồi?", "Lần cuối tôi làm gì ở đây?", "Còn việc gì dang dở?"]),
    );
  }
  const agent = members[0];
  if (agent?.kind === "overview") return h("div", { class: "hint" }, "Hỏi nhanh tình hình tất cả project.", ideas(["Hôm nay các project sao rồi?", "Tôi đang bỏ dở việc gì?", "Nên làm tiếp project nào trước?"]));
  return h("div", { class: "hint" }, "Nhắn riêng thì không gắn project nào, nên agent không đọc được code.", h("br"), "Muốn agent xem code, thêm nó vào phòng của project.");
}

function renderMessages() {
  const box = main.querySelector(".messages");
  const room = currentRoom();
  if (!box || !room) return;
  const pinned = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const messages = state.messages.get(room.id) ?? [];
  const live = state.live.get(room.id);
  const items = [];
  let lastDay = "";
  for (const message of messages) {
    const day = new Date(message.at).toLocaleDateString("vi-VN", { weekday: "long", day: "numeric", month: "numeric" });
    if (day !== lastDay) items.push(h("div", { class: "divider" }, day));
    lastDay = day;
    items.push(messageEl(message, false));
  }
  if (live) items.push(messageEl({ id: live.messageId, author: live.agentId, text: live.text, activity: live.activity, round: live.round, rounds: live.rounds, at: Date.now() }, true));
  box.firstChild.replaceChildren(...(items.length ? items : [emptyHint(room)]));
  if (pinned) box.scrollTop = box.scrollHeight;
}

function renderChat() {
  closePopover();
  const room = currentRoom();
  if (!room) {
    delete main.dataset.roomId;
    main.replaceChildren(
      h(
        "div",
        { class: "welcome" },
        h("h2", null, "Chọn một phòng để bắt đầu"),
        h(
          "ul",
          null,
          h("li", null, h("b", null, "Bảng tiến độ"), " cho xem ngay trạng thái mọi project, không tốn lượt agent nào."),
          h("li", null, h("b", null, "Tổng Quản"), " trả lời nhanh tình hình mọi project."),
          h("li", null, "Mỗi ", h("b", null, "project"), " là một phòng chat. Agent Tiến Độ có sẵn trong đó, bạn thêm agent khác vào khi cần."),
          h("li", null, "Trang ", h("b", null, "Agents"), " là nơi bật tắt quyền và chọn model cho từng agent."),
          h("li", null, "Tạo ", h("b", null, "group"), " để nhiều agent tranh luận một đề bài."),
        ),
      ),
    );
    return;
  }
  const draft = main.querySelector(".composer textarea")?.value ?? "";
  const sameRoom = main.dataset.roomId === room.id;
  main.dataset.roomId = room.id;
  main.dataset.roster = room.memberIds.join();
  const composer = buildComposer(room, sameRoom ? draft : "");
  main.replaceChildren(chatTop(room), h("div", { class: "messages" }, h("div", { class: "messages-inner" })), composer);
  renderMessages();
  const box = main.querySelector(".messages");
  box.scrollTop = box.scrollHeight;
}

/** The header and member strip depend on run state and settings; keep the composer (and its draft) in place. */
function refreshTop() {
  const room = currentRoom();
  const top = main.querySelector(".chat-top");
  if (!room || !top) return;
  closePopover();
  top.replaceWith(chatTop(room));
}

// ----------------------------------------------------------------- composer

function buildComposer(room, draft) {
  const members = membersOf(room);
  const pop = h("div", { class: "mention-pop", hidden: true });
  let options = [];
  let picked = 0;

  const textarea = h("textarea", {
    rows: 1,
    value: draft,
    "aria-label": "Tin nhắn",
    placeholder: room.kind === "group" ? "Gửi đề bài cho cả group, hoặc @tên để hỏi riêng…" : room.kind === "project" && members.length > 1 ? "Nhắn tin, hoặc @tên để hỏi agent khác…" : "Nhắn tin…",
    oninput: () => {
      resize();
      suggest();
    },
    onkeydown: (event) => {
      if (!pop.hidden) {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          picked = (picked + (event.key === "ArrowDown" ? 1 : options.length - 1)) % options.length;
          drawPop();
          return event.preventDefault();
        }
        if (event.key === "Enter" || event.key === "Tab") {
          choose(options[picked]);
          return event.preventDefault();
        }
        if (event.key === "Escape") return void (pop.hidden = true);
      }
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        submit();
      }
    },
  });

  function resize() {
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 180)}px`;
  }

  function suggest() {
    const before = textarea.value.slice(0, textarea.selectionStart);
    const match = room.kind !== "dm" ? /(?:^|\s)@([a-z0-9-]*)$/i.exec(before) : null;
    if (!match) return void (pop.hidden = true);
    const typed = match[1].toLowerCase();
    options = [...members.map((agent) => ({ handle: agent.handle, label: agent.name, agent })), { handle: "all", label: "Tất cả agent trong phòng" }].filter(
      (option) => option.handle.startsWith(typed) || option.label.toLowerCase().includes(typed),
    );
    picked = 0;
    pop.hidden = options.length === 0;
    drawPop();
  }

  function drawPop() {
    pop.replaceChildren(
      ...options.map((option, index) =>
        h(
          "button",
          { class: `row${index === picked ? " active" : ""}`, onmousedown: (event) => (event.preventDefault(), choose(option)) },
          option.agent ? avatar(option.agent, "sm") : h("div", { class: "pico", style: "width:22px;height:22px" }, "∗"),
          h("div", { class: "row-text" }, h("div", { class: "row-name" }, `@${option.handle}`), h("div", { class: "row-sub" }, option.label)),
        ),
      ),
    );
  }

  function choose(option) {
    const caret = textarea.selectionStart;
    const before = textarea.value.slice(0, caret).replace(/@[a-z0-9-]*$/i, `@${option.handle} `);
    textarea.value = before + textarea.value.slice(caret);
    textarea.selectionStart = textarea.selectionEnd = before.length;
    pop.hidden = true;
    textarea.focus();
  }

  function submit() {
    const text = textarea.value.trim();
    if (!text) return;
    textarea.value = "";
    resize();
    pop.hidden = true;
    send(text);
  }

  let note = "Enter để gửi · Shift+Enter xuống dòng";
  if (room.kind === "group") note += " · Nhắn giữa chừng thì agent đang nói sẽ nói xong, rồi group chuyển sang tin mới của bạn";
  if (room.kind === "project" && members.length > 1) note = `Tin thường: ${members[0].name} trả lời · @tên: hỏi agent khác · @all: hỏi cả phòng`;

  queueMicrotask(resize);
  return h("div", { class: "composer-wrap" }, h("div", { class: "composer" }, pop, textarea, h("button", { class: "btn primary", onclick: submit }, "Gửi")), h("div", { class: "composer-note" }, note));
}

// ------------------------------------------------------------- agents page

function openAgents(agentId) {
  closePopover();
  state.view = "agents";
  if (agentId) state.agentId = agentId;
  if (!agentById(state.agentId)) state.agentId = (state.agents.find((agent) => agent.kind === "role") ?? state.agents[0])?.id ?? null;
  history.replaceState(null, "", `#agents${state.agentId ? `/${state.agentId}` : ""}`);
  renderSidebar();
  renderAgents();
}

/** The models as a row of choices. `inherit` describes what "follow the default" resolves to. */
function modelChoice(current, inherit, onPick) {
  const known = state.models.some((model) => model.id === current);
  const choice = (id, title, small, pressed, tip) => h("button", { "aria-pressed": String(pressed), title: tip, onclick: () => onPick(id) }, h("b", null, title), h("small", null, small));
  return h(
    "div",
    { class: "seg", role: "group", "aria-label": "Model" },
    choice("", "Mặc định", inherit, !current, "Dùng model mặc định chung"),
    state.models.map((model) => choice(model.id, model.name, model.cost.replace(/^giá\s*/, ""), model.id === current, `${model.note} · ${model.cost}`)),
    h(
      "button",
      {
        "aria-pressed": String(Boolean(current) && !known),
        title: "Tự nhập tên một model khác",
        onclick: () => {
          const id = prompt("Tên model, ví dụ claude-haiku-4-5:", known ? "" : current)?.trim();
          if (id) onPick(id);
        },
      },
      h("b", null, "Khác"),
      h("small", null, current && !known ? current : "tự nhập tên"),
    ),
  );
}

function agentList() {
  const fallback = h(
    "select",
    { "aria-label": "Model mặc định chung", onchange: (event) => save(() => api("PATCH", "/api/config", { defaultModel: event.target.value })) },
    h("option", { value: "", selected: !state.defaultModel }, "Mặc định của Claude Code"),
    state.models.map((model) => h("option", { value: model.id, selected: model.id === state.defaultModel }, `${model.name} · ${model.cost}`)),
    state.defaultModel && !state.models.some((model) => model.id === state.defaultModel) && h("option", { value: state.defaultModel, selected: true }, state.defaultModel),
  );
  return h(
    "div",
    { class: "alist" },
    h("div", { class: "alist-top" }, h("h2", null, "Agents"), h("button", { class: "btn small primary", onclick: () => agentModal() }, "+ Tạo agent")),
    h("div", { class: "default-model" }, h("span", { class: "label" }, "Model mặc định chung"), fallback),
    state.agents.map((agent) =>
      h(
        "button",
        { class: `aitem${agent.hidden ? " dim" : ""}`, "aria-pressed": String(agent.id === state.agentId), onclick: () => openAgents(agent.id) },
        avatar(agent),
        h("div", { class: "row-text" }, h("div", { class: "row-name" }, agent.name), h("div", { class: "row-sub" }, agent.hidden ? "Đang ẩn" : agent.tagline)),
        h(
          "div",
          { class: "chips" },
          h("span", { class: "chip", title: agent.model ? "Model riêng của agent này" : "Theo model mặc định chung" }, modelShort(effectiveModel(agent))),
          agent.perms.includes("edit") && h("span", { class: "chip on" }, "sửa file"),
          hasGit(agent.perms) && h("span", { class: "chip on" }, "git"),
        ),
      ),
    ),
  );
}

function permTiles(agent) {
  const set = (perms) => {
    agent.perms = perms; // shown at once; the server's answer follows
    renderAgents();
    save(() => api("PATCH", `/api/agents/${agent.id}`, { perms }));
  };
  const tile = (perm) => {
    const on = agent.perms.includes(perm.id);
    return h(
      "button",
      { class: "tile", "aria-pressed": String(on), "data-perm": perm.id, onclick: () => set(flipped(agent.perms, perm.id)) },
      h("span", { class: "tt" }, perm.name),
      h("span", { class: "ind", "aria-hidden": "true" }),
      h("span", { class: "td" }, perm.desc),
      h("span", { class: "lbl" }, on ? "BẬT" : "TẮT"),
    );
  };
  return [
    h("div", { class: "tiles" }, PERMS.filter((perm) => !perm.git).map(tile)),
    h("div", { class: "tiles-label" }, h("span", { class: "label" }, "Lệnh git"), h("span", { class: "note" }, "Agent không tự chạy lệnh. Nó ghi yêu cầu ở cuối tin nhắn, app chạy đúng lệnh đó và hiện kết quả ngay dưới tin. Chỉ khi bạn hỏi thẳng agent này.")),
    h("div", { class: "tiles three" }, PERMS.filter((perm) => perm.git).map(tile)),
  ];
}

function exceptionRows(agent) {
  const key = (project) => `${agent.id}:${project.id}`;
  const shown = state.projects.filter((project) => project.exceptions[agent.id] || state.openExceptions.has(key(project)));
  const rest = state.projects.filter((project) => !shown.includes(project) && !project.hidden);
  const setFor = (project, perms) => save(() => api("PATCH", `/api/projects/${project.id}`, { exception: { agentId: agent.id, perms } }));

  const lines = shown.map((project) => {
    const perms = permsIn(agent, project);
    return h(
      "div",
      { class: "line", "data-project": project.id },
      h("span", { class: "p", title: project.projectPath }, project.name),
      h(
        "div",
        { class: "pchips" },
        PERMS.map((perm) => {
          const on = perms.includes(perm.id);
          const differs = on !== agent.perms.includes(perm.id);
          return h(
            "button",
            { class: `pchip${differs ? " diff" : ""}`, "aria-pressed": String(on), title: `${perm.name}: ${on ? "bật" : "tắt"} ở project này${differs ? ", khác mặc định" : ""}`, onclick: () => setFor(project, flipped(perms, perm.id)) },
            perm.short,
          );
        }),
      ),
      h("span", { class: "sp" }),
      h(
        "button",
        {
          class: "link",
          onclick: () => {
            state.openExceptions.delete(key(project));
            setFor(project, null);
          },
        },
        "Bỏ ngoại lệ",
      ),
    );
  });

  const adder =
    rest.length > 0 &&
    h(
      "div",
      { class: "line" },
      h(
        "select",
        {
          "aria-label": "Thêm ngoại lệ cho một project",
          onchange: (event) => {
            if (!event.target.value) return;
            state.openExceptions.add(`${agent.id}:${event.target.value}`);
            renderAgents();
          },
        },
        h("option", { value: "" }, "Thêm ngoại lệ cho project…"),
        rest.map((project) => h("option", { value: project.id }, project.name)),
      ),
    );

  return h("div", { class: "card exc" }, lines, adder);
}

function agentDetail(agent) {
  if (!agent) return h("div", { class: "detail" }, h("div", { class: "detail-empty" }, "Chọn một agent ở bên trái."));
  const isRole = agent.kind === "role";
  const patch = (body) => save(() => api("PATCH", `/api/agents/${agent.id}`, body));
  const onChange = (name) => (event) => event.target.value.trim() !== (agent[name] ?? "") && patch({ [name]: event.target.value });
  const blurOnEnter = (event) => event.key === "Enter" && event.target.blur();

  const parts = [
    h(
      "div",
      { class: "dhead" },
      avatar(agent, "lg"),
      h(
        "div",
        { class: "dhead-text" },
        h("input", { type: "text", class: "title-input", value: agent.name, "aria-label": "Tên agent", maxLength: 40, onchange: onChange("name"), onkeydown: blurOnEnter }),
        h("div", { class: "handle" }, `@${agent.handle}`),
      ),
      h("button", { class: "btn", onclick: () => openAgent(agent.id) }, "Nhắn riêng"),
    ),
  ];

  if (isRole) {
    parts.push(
      h("input", { type: "text", class: "tagline-input", value: agent.tagline, placeholder: "Một dòng mô tả, hiện dưới tên", "aria-label": "Mô tả ngắn", maxLength: 80, onchange: onChange("tagline"), onkeydown: blurOnEnter }),
      h(
        "section",
        { class: "sec" },
        h("h3", null, "Quyền"),
        h("p", { class: "note" }, "Áp dụng ở mọi project agent này được thêm vào. Bấm một ô để bật hoặc tắt, thay đổi được lưu ngay."),
        permTiles(agent),
      ),
    );
  } else {
    parts.push(h("section", { class: "sec" }, h("h3", null, "Quyền"), h("p", { class: "note" }, "Mỗi lượt, agent này nhận bản tóm tắt trạng thái của mọi project đang hiện. Nó không đụng tới file, nên không có ô quyền nào để bật.")));
  }

  parts.push(
    h(
      "section",
      { class: "sec" },
      h("h3", null, "Model"),
      h("p", { class: "note" }, "Model nhỏ hơn thì nhanh hơn và đỡ tốn hạn mức. Giá ghi theo bảng giá API."),
      modelChoice(agent.model ?? "", state.defaultModel ? modelLabel(state.defaultModel) : "Claude Code", (model) => patch({ model })),
    ),
  );

  if (isRole) {
    parts.push(
      h(
        "section",
        { class: "sec" },
        h("h3", null, "Ngoại lệ theo project"),
        h("p", { class: "note" }, "Ở project nào cần khác với mặc định trên thì đặt riêng tại đây. Chấm cam đánh dấu ô khác mặc định."),
        exceptionRows(agent),
      ),
    );
  }

  parts.push(
    h(
      "section",
      { class: "sec" },
      h("h3", null, isRole ? "Vai trò và cách tranh luận" : "Ghi chú cho agent"),
      h("textarea", {
        class: "persona-input",
        value: agent.persona ?? "",
        "aria-label": isRole ? "Vai trò và cách tranh luận" : "Ghi chú cho agent",
        placeholder: isRole ? "Agent này nhìn vấn đề từ góc nào, quan tâm điều gì, tranh luận kiểu gì…" : "Điều agent nên biết khi báo cáo cho bạn (tuỳ chọn).",
        onchange: onChange("persona"),
      }),
    ),
  );

  if (isRole) {
    parts.push(
      h(
        "div",
        { class: "danger-zone" },
        h("button", { class: "switch", "aria-pressed": String(Boolean(agent.hidden)), onclick: () => patch({ hidden: !agent.hidden }) }, h("span", { class: "ind", "aria-hidden": "true" }), "Ẩn agent này khỏi danh sách thêm vào phòng"),
        h("span", { class: "sp" }),
        h(
          "button",
          {
            class: "btn small danger",
            onclick: () => {
              if (!confirm(`Xoá agent "${agent.name}"? Nó sẽ rời mọi phòng, và cuộc nhắn riêng với nó bị xoá.`)) return;
              state.agentId = null;
              save(() => api("DELETE", `/api/agents/${agent.id}`));
            },
          },
          "Xoá agent",
        ),
      ),
    );
  }

  parts.push(h("div", { class: "saved", "aria-live": "polite" }, state.savedAt ? `Đã lưu lúc ${clock(state.savedAt)}` : ""));
  return h("div", { class: "detail" }, h("div", { class: "detail-inner" }, parts));
}

function renderAgents() {
  if (!agentById(state.agentId)) state.agentId = (state.agents.find((agent) => agent.kind === "role") ?? state.agents[0])?.id ?? null;
  const old = main.querySelector(".agents-view");
  const oldList = old?.querySelector(".alist");
  const oldDetail = old?.querySelector(".detail");
  const sameAgent = oldDetail?.dataset.agentId === state.agentId;
  const list = agentList();
  const listScroll = oldList?.scrollTop ?? 0;
  // Never redraw a text box out from under someone typing in it; the detail is redrawn when they leave it.
  if (sameAgent && oldDetail.contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) {
    oldList.replaceWith(list);
    list.scrollTop = listScroll;
    return;
  }
  const detail = agentDetail(agentById(state.agentId));
  detail.dataset.agentId = state.agentId ?? "";
  const detailScroll = sameAgent ? oldDetail.scrollTop : 0;
  delete main.dataset.roomId;
  main.replaceChildren(h("div", { class: "agents-view" }, list, detail));
  list.scrollTop = listScroll;
  detail.scrollTop = detailScroll;
}

// -------------------------------------------------------------------- board

/** Reads every project's status again. Only git and the session logs are read: no agent runs. */
async function loadBoard() {
  if (state.boardBusy) return;
  state.boardBusy = true;
  if (state.view === "board") renderBoard();
  try {
    const data = await api("GET", `/api/board${state.showHidden ? "?hidden" : ""}`);
    state.board = { at: data.at, byId: new Map(data.projects.map((status) => [status.id, status])) };
    state.boardError = "";
  } catch (error) {
    state.boardError = error.message;
  }
  state.boardBusy = false;
  if (state.view === "board") renderBoard();
}

function openBoard() {
  closePopover();
  state.view = "board";
  // Coming back to the app with no address lands on whatever was open last.
  localStorage.removeItem("roomId");
  history.replaceState(null, "", "#board");
  renderSidebar();
  renderBoard();
  loadBoard();
}

/** Work that is on this machine only: files not committed, or commits not pushed. */
const hasOpenWork = (status) => Boolean(status?.git && (status.git.changeCount || status.git.ahead));

/** A piece of a card that unfolds, and stays that way while the board refreshes itself. */
function unfold(key, summary, body) {
  return h(
    "details",
    {
      open: state.boardOpen.has(key),
      ontoggle: (event) => (event.target.open ? state.boardOpen.add(key) : state.boardOpen.delete(key)),
    },
    h("summary", null, summary),
    body,
  );
}

function boardCard(project) {
  const status = state.board?.byId.get(project.id);
  const git = status?.git;
  const session = status?.session;
  const activeAt = session?.at ?? status?.lastActivity ?? project.lastActivity;
  const live = Date.now() - activeAt < 120_000;
  const stat = (label, value, extra) =>
    h("div", { class: `stat${extra?.warn ? " warn" : ""}${extra?.dim ? " dim" : ""}`, title: extra?.title }, h("span", { class: "label" }, label), h("b", null, value), extra?.sub && h("small", null, extra.sub));

  let stats;
  if (!status) {
    stats = h("div", { class: "stats" }, ["Nhánh", "Chưa commit", "Chưa push", "Commit cuối"].map((label) => stat(label, "…", { dim: true })));
  } else if (!git) {
    stats = h("div", { class: "bnote" }, status.missing ? "Thư mục này không còn trên máy, chỉ còn nhật ký Claude Code." : "Thư mục này không phải git repo, nên không có trạng thái code.");
  } else {
    stats = h(
      "div",
      { class: "stats" },
      stat("Nhánh", git.branch ?? "detached", { title: git.branch ?? "HEAD không nằm trên nhánh nào" }),
      stat("Chưa commit", `${git.changeCount} file`, { warn: git.changeCount > 0, dim: !git.changeCount }),
      git.ahead === undefined
        ? stat("Chưa push", "—", { dim: true, title: "Nhánh này chưa theo nhánh nào trên remote, nên không đếm được" })
        : stat("Chưa push", `${git.ahead} commit`, { warn: git.ahead > 0, dim: !git.ahead }),
      stat("Commit cuối", git.lastCommitAt ? relTime(git.lastCommitAt) : "chưa có", { dim: !git.lastCommitAt, sub: git.lastCommit, title: git.lastCommit }),
    );
  }

  const said = (who, entry, part) =>
    entry &&
    h(
      "div",
      { class: "said" },
      h("span", { class: "label" }, entry.at ? `${who} · ${relTime(entry.at)}` : who),
      // Folded: the first couple of lines as plain words. Unfolded: the message as it was written.
      unfold(`${project.id}:${part}`, [h("span", { class: "when-closed" }, plain(entry.text).slice(0, 260)), h("span", { class: "when-open" }, "Thu gọn")], h("div", { class: "bubble full", html: markdown(entry.text) })),
    );

  // Folded, a project is one line: enough to tell whether it needs a look. The rest shows when it is opened.
  const key = `${project.id}:card`;
  const open = state.boardOpen.has(key);
  let flags;
  if (!status) flags = h("span", { class: "chip" }, "…");
  else if (!git) flags = h("span", { class: "chip" }, status.missing ? "thư mục không còn" : "không phải git");
  else {
    flags = [
      git.changeCount > 0 && h("span", { class: "chip on" }, `${git.changeCount} chưa commit`),
      git.ahead > 0 && h("span", { class: "chip on" }, `${git.ahead} chưa push`),
      !git.changeCount && !git.ahead && h("span", { class: "chip" }, "sạch"),
    ];
  }
  const head = h(
    "button",
    {
      class: "brow",
      "aria-expanded": String(open),
      onclick: () => {
        open ? state.boardOpen.delete(key) : state.boardOpen.add(key);
        renderBoard();
      },
    },
    pico(project.name),
    h("div", { class: "row-text" }, h("div", { class: "bname" }, project.name), session?.title ? h("div", { class: "row-sub" }, session.title) : h("div", { class: "bpath", title: project.projectPath }, h("bdi", null, project.projectPath))),
    h("span", { class: "bbranch", title: git?.branch }, git?.branch ?? ""),
    h("span", { class: "bflags" }, flags),
    live
      ? h("span", { class: "blive", title: "Nhật ký Claude Code của project này vừa được ghi trong 2 phút qua" }, h("span", { class: "pulse" }), "Đang hoạt động")
      : h("span", { class: "bwhen" }, relTime(activeAt)),
    h("span", { class: "bchev", "aria-hidden": "true" }, "›"),
  );
  if (!open) return h("article", { class: `bcard${project.hidden ? " dim" : ""}`, "data-project": project.id }, head);

  return h(
    "article",
    { class: `bcard open${project.hidden ? " dim" : ""}`, "data-project": project.id },
    head,
    h(
      "div",
      { class: "bbody" },
      h("div", { class: "bbody-top" }, h("div", { class: "bpath", title: project.projectPath }, h("bdi", null, project.projectPath)), h("button", { class: "btn small", onclick: () => openProject(project.id) }, "Mở phòng")),
      stats,
      git?.changeCount > 0 &&
        unfold(
          `${project.id}:files`,
          `Xem ${git.changeCount} file chưa commit`,
          h("pre", { class: "bfiles" }, git.changes.join("\n"), git.changeCount > git.changes.length && `\n… và ${git.changeCount - git.changes.length} file nữa`),
        ),
      status &&
        h(
          "div",
          { class: "bsession" },
          h("div", { class: "label" }, "Phiên Claude Code gần nhất"),
          session?.title && h("div", { class: "btitle" }, session.title),
          said("Bạn hỏi", session?.lastAsk, "ask"),
          said("Claude báo", session?.lastReply, "reply"),
          !session?.lastAsk && !session?.lastReply && h("div", { class: "bnote" }, "Không đọc được tin nhắn nào trong phiên gần nhất."),
        ),
    ),
  );
}

function renderBoard() {
  closePopover();
  const scrollTop = main.querySelector(".board")?.scrollTop ?? 0;
  const projects = state.projects.filter((project) => state.showHidden || !project.hidden);
  const open = projects.filter((project) => hasOpenWork(state.board?.byId.get(project.id)));
  const shown = state.boardFilter === "open" ? open : projects;
  const filter = (value, label) =>
    h(
      "button",
      {
        "aria-pressed": String(state.boardFilter === value),
        onclick: () => {
          state.boardFilter = value;
          renderBoard();
        },
      },
      label,
    );

  let note = "Đọc thẳng từ git và nhật ký Claude Code, không gọi agent nào";
  if (state.board) note += ` · cập nhật lúc ${clock(state.board.at)}`;

  const board = h(
    "div",
    { class: "board" },
    h(
      "div",
      { class: "board-top" },
      h("div", { class: "board-title" }, h("h2", null, "Bảng tiến độ"), h("div", { class: "sub" }, note)),
      shown.some((project) => state.boardOpen.has(`${project.id}:card`)) &&
        h(
          "button",
          {
            class: "link",
            onclick: () => {
              state.boardOpen.clear();
              renderBoard();
            },
          },
          "Thu gọn hết",
        ),
      h("div", { class: "seg mini", role: "group", "aria-label": "Lọc project" }, filter("all", `Tất cả ${projects.length}`), filter("open", `Còn dang dở ${state.board ? open.length : "…"}`)),
      h("button", { class: "btn small", disabled: state.boardBusy, onclick: () => loadBoard() }, state.boardBusy ? "Đang đọc…" : "Làm mới"),
    ),
    state.boardError && h("div", { class: "error" }, `Không đọc được trạng thái: ${state.boardError}`),
    shown.length
      ? h("div", { class: "card blist" }, shown.map(boardCard))
      : h("div", { class: "board-empty" }, projects.length ? "Không project nào còn file chưa commit hay commit chưa push." : "Chưa thấy project nào dùng Claude Code trên máy này."),
  );
  delete main.dataset.roomId;
  main.replaceChildren(board);
  board.scrollTop = scrollTop;
}

// ------------------------------------------------------------------- modals

function openModal(title, build) {
  closePopover();
  const close = () => modalRoot.replaceChildren();
  const error = h("div", { class: "form-error", role: "alert" });
  const run = async (task) => {
    error.textContent = "";
    try {
      await task();
      close();
    } catch (failure) {
      error.textContent = failure.message;
    }
  };
  const modal = h("div", { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": title }, h("h3", null, title), build({ close, run }), error);
  const scrim = h("div", { class: "scrim", onmousedown: (event) => event.target === scrim && close(), onkeydown: (event) => event.key === "Escape" && close() }, modal);
  modalRoot.replaceChildren(scrim);
  modal.querySelector("input[type=text], textarea")?.focus();
}

const field = (label, control, hint) => h("label", { class: "field" }, h("span", null, label), control, hint && h("small", null, hint));

async function clearHistory(room) {
  if (!confirm(`Xoá toàn bộ tin nhắn trong "${room.name}"?`)) return;
  await api("DELETE", `/api/rooms/${room.id}/messages`);
  state.messages.set(room.id, []);
  renderMessages();
}

/** A scrolling list of things to tick. */
function checklist(items, chosen, lead, sub, none) {
  return h(
    "div",
    { class: "picker" },
    items.length
      ? items.map((item) =>
          h(
            "label",
            null,
            h("input", { type: "checkbox", checked: chosen.has(item.id), onchange: (event) => (event.target.checked ? chosen.add(item.id) : chosen.delete(item.id)) }),
            lead(item),
            h("div", { class: "row-text" }, h("div", { class: "row-name" }, item.name), h("div", { class: "row-sub" }, sub(item))),
          ),
        )
      : h("div", { class: "none" }, none),
  );
}

function groupModal(room) {
  const members = new Set(room?.memberIds ?? []);
  const projects = new Set(room?.projectIds ?? []);
  openModal(room ? "Sửa group" : "Tạo group", ({ close, run }) => {
    const name = h("input", { type: "text", value: room?.name ?? "", placeholder: "Ví dụ: Đổi API đăng nhập" });
    const rounds = h(
      "select",
      null,
      Array.from({ length: state.maxRounds }, (_, index) => h("option", { value: String(index + 1), selected: (room?.rounds ?? 2) === index + 1 }, `${index + 1} vòng`)),
    );
    const save = () =>
      run(async () => {
        const body = { name: name.value, rounds: Number(rounds.value), memberIds: [...members], projectIds: [...projects] };
        const saved = room ? await api("PATCH", `/api/rooms/${room.id}`, body) : await api("POST", "/api/rooms", body);
        await loadState();
        if (!room) await openRoom(saved.id);
      });
    return [
      field("Tên group", name),
      field(
        "Agent tham gia",
        checklist(state.agents.filter((agent) => !agent.hidden || members.has(agent.id)), members, (agent) => avatar(agent, "sm"), (agent) => agent.tagline, "Chưa có agent nào."),
        "Agent xem được tiến độ và Tổng Quản nói trước, để các agent khác có dữ kiện mà bàn.",
      ),
      field(
        "Project được bàn tới",
        checklist(state.projects.filter((project) => !project.hidden || projects.has(project.id)), projects, (project) => pico(project.name), (project) => project.projectPath, "Chưa thấy project nào."),
        "Agent trong group đọc được code của những project này, theo quyền của từng agent. Không chọn project nào thì cả group chỉ bàn trên lời nói.",
      ),
      field("Số vòng cho mỗi tin nhắn của bạn", rounds, "Mỗi vòng, từng agent nói một lượt. Nhiều vòng thì tranh luận sâu hơn và tốn hạn mức Claude hơn."),
      h(
        "div",
        { class: "modal-actions" },
        room &&
          h(
            "button",
            {
              class: "btn small danger",
              onclick: () =>
                confirm(`Xoá group "${room.name}" và toàn bộ tin nhắn?`) &&
                run(async () => {
                  await api("DELETE", `/api/rooms/${room.id}`);
                  state.messages.delete(room.id);
                  if (state.roomId === room.id) state.roomId = null;
                  await loadState();
                }),
            },
            "Xoá group",
          ),
        room && h("button", { class: "btn small", onclick: () => (close(), clearHistory(room)) }, "Xoá lịch sử"),
        h("span", { class: "spacer" }),
        h("button", { class: "btn", onclick: close }, "Huỷ"),
        h("button", { class: "btn primary", onclick: save }, room ? "Lưu" : "Tạo group"),
      ),
    ];
  });
}

/** A project has a name, a note and a place in the list. Models and permissions belong to agents. */
function projectModal(project) {
  openModal("Sửa project", ({ close, run }) => {
    const name = h("input", { type: "text", value: project.name });
    const note = h("textarea", { value: project.note, placeholder: "Điều các agent nên biết về project này mà log và code không nói (tuỳ chọn)." });
    const hidden = h("input", { type: "checkbox", checked: project.hidden });
    const room = roomById(project.id);
    const save = () =>
      run(async () => {
        await api("PATCH", `/api/projects/${project.id}`, { name: name.value, note: note.value, hidden: hidden.checked });
        await loadState();
      });
    return [
      field("Tên", name, "Để trống để dùng lại tên thư mục."),
      field("Ghi chú cho các agent", note, "Mọi agent trong phòng của project này đều đọc được ghi chú."),
      h("div", { class: "field" }, h("span", null, "Thư mục"), h("small", null, project.projectPath)),
      h("label", { class: "check field" }, hidden, "Ẩn project này khỏi thanh bên"),
      h(
        "div",
        { class: "modal-actions" },
        room && h("button", { class: "btn small", onclick: () => (close(), clearHistory(room)) }, "Xoá lịch sử"),
        h("span", { class: "spacer" }),
        h("button", { class: "btn", onclick: close }, "Huỷ"),
        h("button", { class: "btn primary", onclick: save }, "Lưu"),
      ),
    ];
  });
}

function agentModal() {
  openModal("Tạo agent", ({ close, run }) => {
    const name = h("input", { type: "text", placeholder: "Ví dụ: QA khó tính" });
    const tagline = h("input", { type: "text", placeholder: "Một dòng mô tả, hiện dưới tên" });
    const persona = h("textarea", { placeholder: "Agent này nhìn vấn đề từ góc nào, quan tâm điều gì, tranh luận kiểu gì…" });
    const create = () =>
      run(async () => {
        const made = await api("POST", "/api/agents", { name: name.value, tagline: tagline.value, persona: persona.value });
        await loadState();
        openAgents(made.id);
      });
    return [
      field("Tên", name),
      field("Mô tả ngắn", tagline),
      field("Vai trò và cách tranh luận", persona, "Agent mới chỉ được đọc và tìm trong code. Quyền khác và model thì chỉnh ở trang Agents sau khi tạo."),
      h("div", { class: "modal-actions" }, h("span", { class: "spacer" }), h("button", { class: "btn", onclick: close }, "Huỷ"), h("button", { class: "btn primary", onclick: create }, "Tạo agent")),
    ];
  });
}

// --------------------------------------------------------------- live state

async function loadState(rescan = false) {
  const data = await api("GET", `/api/state${rescan ? "?rescan" : ""}`);
  Object.assign(state, { userName: data.userName, defaultModel: data.defaultModel ?? "", models: data.models ?? [], agents: data.agents, projects: data.projects ?? [], rooms: data.rooms, maxRounds: data.maxRounds });
  state.live = new Map(data.live.map((turn) => [turn.roomId, turn]));
  if (state.roomId && !roomById(state.roomId)) state.roomId = null;
  renderSidebar();
  if (state.view === "agents") return renderAgents();
  if (state.view === "board") return renderBoard();
  const room = currentRoom();
  // The composer's @ list is built from the members, so a changed roster needs a full redraw.
  const sameRoster = main.dataset.roster === (room?.memberIds.join() ?? "");
  if (room && main.dataset.roomId === state.roomId && sameRoster) {
    refreshTop();
    renderMessages();
  } else {
    renderChat();
  }
}

let reloadTimer;
const reloadSoon = () => {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => loadState().catch(console.error), 80);
};

function onEvent(event) {
  if (event.type === "hello") {
    // First connect, or a reconnect after the server restarted: anything may have changed.
    const roomId = state.roomId;
    state.messages.clear();
    loadState()
      .then(() => (state.view === "board" ? loadBoard() : state.view === "room" && roomId && roomById(roomId) && openRoom(roomId)))
      .catch(console.error);
  } else if (event.type === "state") {
    reloadSoon();
  } else if (event.type === "message") {
    const list = state.messages.get(event.roomId);
    if (list && !list.some((message) => message.id === event.message.id)) list.push(event.message);
    if (state.view === "room" && event.roomId === state.roomId) {
      renderMessages();
      const box = main.querySelector(".messages");
      if (box) box.scrollTop = box.scrollHeight;
    }
  } else if (event.type === "message_update") {
    // A push the admin answered, or passed-on work that got its answer: the message now carries what happened.
    const list = state.messages.get(event.roomId);
    const index = list?.findIndex((message) => message.id === event.message.id) ?? -1;
    if (index >= 0) list[index] = event.message;
    if (state.view === "room" && event.roomId === state.roomId) renderMessages();
  } else if (event.type === "turn") {
    state.live.set(event.live.roomId, event.live);
    if (state.view === "room" && event.live.roomId === state.roomId) renderMessages();
  } else if (event.type === "turn_end") {
    state.live.delete(event.roomId);
    const list = state.messages.get(event.roomId);
    if (event.message && list && !list.some((message) => message.id === event.message.id)) list.push(event.message);
    const room = roomById(event.roomId);
    if (room && event.message) Object.assign(room, { lastAt: event.message.at, lastText: (event.message.text || event.message.error || "").replace(/[*_`#>|]/g, "").replace(/\s+/g, " ").trim().slice(0, 80) });
    if (state.view === "room" && event.roomId === state.roomId) renderMessages();
  } else if (event.type === "run") {
    const room = roomById(event.roomId);
    if (room) room.running = event.running;
    renderSidebar();
    if (state.view === "room" && event.roomId === state.roomId) refreshTop();
  }
}

// The open page is in the address, so a reload or a bookmark comes back to it.
const start = location.hash.slice(1);
if (start === "agents" || start.startsWith("agents/")) {
  state.view = "agents";
  state.agentId = start.split("/")[1] ?? null;
} else if (start === "board" || (!start && !localStorage.getItem("roomId"))) {
  // With nothing to come back to, the board is the place to start.
  state.view = "board";
} else {
  state.roomId = start || localStorage.getItem("roomId");
}
applyTheme();
if (state.view === "room") renderChat();
const source = new EventSource("/api/events");
source.onmessage = (message) => onEvent(JSON.parse(message.data));
// Relative times in the sidebar go stale otherwise. An open board is read again too: that costs no agent turn.
setInterval(() => {
  renderSidebar();
  if (state.view === "board" && !document.hidden) loadBoard();
}, 60_000);
document.addEventListener("visibilitychange", () => {
  if (state.view === "board" && !document.hidden && Date.now() - (state.board?.at ?? 0) > 30_000) loadBoard();
});
