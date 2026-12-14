// Agent Conversation: the chat UI. No build step, no dependencies.

const state = {
  userName: "Admin",
  defaultModel: "",
  models: [], // the choices in the model picker
  agents: [],
  rooms: [],
  maxRounds: 5,
  roomId: null,
  messages: new Map(), // roomId -> Message[]
  live: new Map(), // roomId -> turn being written right now
  showHidden: false,
};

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
const roomById = (id) => state.rooms.find((room) => room.id === id);
const currentRoom = () => roomById(state.roomId);

function initials(name) {
  const words = name.split(/[\s\-_./]+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : name.slice(0, 2);
  return letters.toUpperCase();
}

function avatar(agent, small) {
  if (!agent) return h("div", { class: `avatar${small ? " sm" : ""}`, style: "background: var(--ink-3)" }, "?");
  return h("div", { class: `avatar${small ? " sm" : ""}`, style: `background:${agent.color}`, title: `${agent.name} (@${agent.handle})` }, initials(agent.name));
}

function relTime(ts) {
  const minutes = Math.round((Date.now() - ts) / 60000);
  if (minutes < 1) return "vừa xong";
  if (minutes < 60) return `${minutes} phút trước`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} giờ trước`;
  const days = Math.round(hours / 24);
  return days < 60 ? `${days} ngày trước` : `${Math.round(days / 30)} tháng trước`;
}

const clock = (ts) => new Date(ts).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });

/** "claude-sonnet-5-5" -> "Sonnet 5.5". Ids outside the list lose only the prefix and the date. */
function modelLabel(id) {
  if (!id) return "mặc định của Claude Code";
  return state.models.find((model) => model.id === id)?.name ?? id.replace(/^claude-/, "").replace(/-\d{8}$/, "");
}

/** The model an agent's next turn will use: its own, else the app-wide default. */
const effectiveModel = (agent) => agent?.model || state.defaultModel;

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

// ------------------------------------------------------------------ sidebar

const sidebar = document.getElementById("sidebar");
const main = document.getElementById("main");
const modalRoot = document.getElementById("modal-root");

function agentRow(agent) {
  const room = roomById(`dm_${agent.id}`);
  let sub = agent.tagline;
  if (agent.kind === "project") sub = agent.missing ? "Thư mục không còn" : `Hoạt động ${relTime(agent.lastActivity)}`;
  return h(
    "button",
    {
      class: `row${state.roomId === `dm_${agent.id}` ? " active" : ""}${agent.hidden ? " dim" : ""}`,
      onclick: () => openAgent(agent.id),
      title: `${agent.kind === "project" ? agent.projectPath : agent.tagline}\nModel: ${modelLabel(effectiveModel(agent))}`,
    },
    avatar(agent),
    h("div", { class: "row-text" }, h("div", { class: "row-name" }, agent.name), h("div", { class: "row-sub" }, sub)),
    agent.access === "edit" && h("span", { class: "tag warn", title: "Agent này được sửa file khi bạn nhắn riêng hoặc @gọi tên" }, "sửa code"),
    room?.running && h("span", { class: "pulse", title: "Đang trả lời" }),
  );
}

function renderSidebar() {
  const keepScroll = sidebar.querySelector(".side-scroll")?.scrollTop ?? 0;
  const visible = (agent) => state.showHidden || !agent.hidden;
  const overview = state.agents.filter((agent) => agent.kind === "overview");
  const projects = state.agents.filter((agent) => agent.kind === "project");
  const roles = state.agents.filter((agent) => agent.kind === "role");
  const hiddenCount = state.agents.filter((agent) => agent.hidden).length;
  const groups = state.rooms.filter((room) => room.kind === "group").sort((a, b) => b.lastAt - a.lastAt);

  const scroll = h(
    "div",
    { class: "side-scroll" },
    overview.map(agentRow),
    h("div", { class: "side-label" }, "Group", h("button", { class: "icon-btn", title: "Tạo group", onclick: () => groupModal() }, "+")),
    groups.length
      ? groups.map((room) =>
          h(
            "button",
            { class: `row${state.roomId === room.id ? " active" : ""}`, onclick: () => openRoom(room.id) },
            h("div", { class: "avatar group" }, initials(room.name)),
            h("div", { class: "row-text" }, h("div", { class: "row-name" }, room.name), h("div", { class: "row-sub" }, room.lastText || `${room.memberIds.length} agent`)),
            room.running && h("span", { class: "pulse", title: "Đang thảo luận" }),
          ),
        )
      : h("div", { class: "side-empty" }, "Chưa có group nào."),
    h("div", { class: "side-label" }, "Project"),
    projects.filter(visible).length ? projects.filter(visible).map(agentRow) : h("div", { class: "side-empty" }, "Chưa thấy project nào dùng Claude Code."),
    h("div", { class: "side-label" }, "Vai trò", h("button", { class: "icon-btn", title: "Tạo agent vai trò", onclick: () => agentModal() }, "+")),
    roles.filter(visible).map(agentRow),
  );

  sidebar.replaceChildren(
    h("div", { class: "side-head" }, h("h1", null, "Agent Conversation"), h("button", { class: "icon-btn", title: "Quét lại project", onclick: () => loadState(true) }, "↻")),
    scroll,
    h(
      "div",
      { class: "side-foot" },
      hiddenCount > 0 &&
        h(
          "label",
          null,
          h("input", {
            type: "checkbox",
            checked: state.showHidden,
            onchange: (event) => {
              state.showHidden = event.target.checked;
              renderSidebar();
            },
          }),
          `Hiện ${hiddenCount} agent đang ẩn`,
        ),
      h("button", { class: "link", onclick: modelsModal, title: "Chọn model cho từng agent" }, `Model: ${modelLabel(state.defaultModel)}`),
      h("button", { class: "link", onclick: renameUser, title: "Đổi tên agent dùng để gọi bạn" }, `Bạn là: ${state.userName}`),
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

async function openRoom(roomId) {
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

function chatHeader(room) {
  const dmAgent = room.kind === "dm" ? agentById(room.memberIds[0]) : null;
  const members = room.memberIds.map(agentById).filter(Boolean);
  const actions = [];
  if (room.running) actions.push(h("button", { class: "btn danger", onclick: () => act("stop") }, "Dừng"));
  if (room.kind === "group") {
    const setRounds = (rounds) => api("PATCH", `/api/rooms/${room.id}`, { rounds }).catch((error) => alert(error.message));
    actions.push(
      h(
        "div",
        { class: "stepper optional", title: "Mỗi agent nói mấy lượt cho một tin nhắn của bạn" },
        "Vòng",
        h("button", { class: "icon-btn", disabled: room.rounds <= 1, onclick: () => setRounds(room.rounds - 1) }, "−"),
        h("b", null, String(room.rounds)),
        h("button", { class: "icon-btn", disabled: room.rounds >= state.maxRounds, onclick: () => setRounds(room.rounds + 1) }, "+"),
      ),
      h("button", { class: "btn", title: "Cho cả group nói thêm một vòng", onclick: () => act("continue") }, "Thêm vòng"),
      h("button", { class: "btn", title: "Nhờ Thư Ký tổng kết cuộc thảo luận", onclick: () => act("conclude") }, "Chốt"),
      h("button", { class: "icon-btn", title: "Sửa group", onclick: () => groupModal(room) }, "⚙"),
    );
  } else if (dmAgent) {
    actions.push(
      h("button", { class: "btn optional", onclick: () => clearHistory(room) }, "Xoá lịch sử"),
      h("button", { class: "icon-btn", title: "Sửa agent", onclick: () => agentModal(dmAgent) }, "⚙"),
    );
  }
  const sub =
    room.kind === "group"
      ? members.map((agent) => `@${agent.handle}`).join("  ·  ") || "Chưa có agent"
      : dmAgent
        ? dmAgent.kind === "project"
          ? `${dmAgent.projectPath} · ${modelLabel(effectiveModel(dmAgent))}`
          : `@${dmAgent.handle} · ${dmAgent.tagline} · ${modelLabel(effectiveModel(dmAgent))}`
        : "Agent này đã bị xoá";
  return h(
    "div",
    { class: "chat-head" },
    room.kind === "group" ? h("div", { class: "avatar group" }, initials(room.name)) : avatar(dmAgent),
    h("div", { class: "chat-title" }, h("div", { class: "name" }, room.kind === "dm" && dmAgent ? dmAgent.name : room.name), h("div", { class: "sub", title: sub }, sub)),
    h("div", { class: "head-actions" }, actions),
  );
}

function messageEl(message, live) {
  if (message.author === "user") {
    return h("div", { class: "msg me" }, h("div", { class: "msg-body" }, h("div", { class: "msg-meta" }, clock(message.at)), h("div", { class: "bubble", html: inline(escapeHtml(message.text)) })));
  }
  const agent = agentById(message.author);
  const meta = [h("span", { class: "who", style: `color:${agent?.color ?? "inherit"}` }, agent?.name ?? "Agent đã xoá")];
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
  if (message.editedFiles?.length) body.push(h("div", { class: "edited", title: "Xem lại bằng git diff trong project" }, h("b", null, "Đã sửa: "), message.editedFiles.join(", ")));
  if (message.error) body.push(h("div", { class: "error" }, message.error));
  return h("div", { class: `msg${message.kind === "summary" ? " summary" : ""}`, "data-id": message.id }, avatar(agent), h("div", { class: "msg-body" }, body));
}

function emptyHint(room) {
  const agent = room.kind === "dm" ? agentById(room.memberIds[0]) : null;
  if (room.kind === "group") {
    return h("div", { class: "hint" }, "Gửi đề bài để bắt đầu. Mỗi agent sẽ lần lượt nói, đủ số vòng thì dừng và chờ bạn.", h("br"), "Gõ @ để hỏi riêng một agent.");
  }
  const ideas =
    agent?.kind === "project"
      ? ["Tiến độ tới đâu rồi?", "Lần cuối tôi làm gì ở đây?", "Còn việc gì dang dở?"]
      : agent?.kind === "overview"
        ? ["Hôm nay các project sao rồi?", "Tôi đang bỏ dở việc gì?", "Nên làm tiếp project nào trước?"]
        : [];
  return h(
    "div",
    { class: "hint" },
    agent?.kind === "project" ? "Agent này đọc log Claude Code và git của project để trả lời. Nó chỉ đọc, không sửa gì." : agent?.kind === "overview" ? "Hỏi nhanh tình hình tất cả project." : "Nhắn để trò chuyện, hoặc thêm agent này vào một group.",
    h("div", { class: "chips" }, ideas.map((idea) => h("button", { class: "btn", onclick: () => send(idea) }, idea))),
  );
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
  const room = currentRoom();
  if (!room) {
    main.replaceChildren(
      h(
        "div",
        { class: "welcome" },
        h("h2", null, "Chọn một agent để bắt đầu"),
        h(
          "ul",
          null,
          h("li", null, h("b", null, "Tổng Quản"), " trả lời nhanh tình hình mọi project."),
          h("li", null, "Mỗi ", h("b", null, "project"), " có một agent đọc log Claude Code và git của project đó."),
          h("li", null, "Tạo ", h("b", null, "group"), ", thêm agent project và agent vai trò vào để tụi nó tranh luận một đề bài."),
        ),
      ),
    );
    return;
  }
  const draft = main.querySelector("textarea")?.value ?? "";
  const sameRoom = main.dataset.roomId === room.id;
  main.dataset.roomId = room.id;
  const composer = buildComposer(room, sameRoom ? draft : "");
  main.replaceChildren(chatHeader(room), h("div", { class: "messages" }, h("div", { class: "messages-inner" })), composer);
  renderMessages();
  const box = main.querySelector(".messages");
  box.scrollTop = box.scrollHeight;
}

/** Only the header depends on run state and member lists; keep the composer (and its draft) in place. */
function refreshHeader() {
  const room = currentRoom();
  const head = main.querySelector(".chat-head");
  if (room && head) head.replaceWith(chatHeader(room));
}

// ----------------------------------------------------------------- composer

function buildComposer(room, draft) {
  const members = room.memberIds.map(agentById).filter(Boolean);
  const pop = h("div", { class: "mention-pop", hidden: true });
  let options = [];
  let picked = 0;

  const textarea = h("textarea", {
    rows: 1,
    value: draft,
    placeholder: room.kind === "group" ? "Gửi đề bài cho cả group, hoặc @tên để hỏi riêng…" : "Nhắn tin…",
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
    const match = room.kind === "group" ? /(?:^|\s)@([a-z0-9-]*)$/i.exec(before) : null;
    if (!match) return void (pop.hidden = true);
    const typed = match[1].toLowerCase();
    options = [...members.map((agent) => ({ handle: agent.handle, label: agent.name, agent })), { handle: "all", label: "Tất cả agent trong group" }].filter(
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
          option.agent ? avatar(option.agent, true) : h("div", { class: "avatar sm group" }, "∗"),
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

  queueMicrotask(resize);
  return h(
    "div",
    { class: "composer-wrap" },
    h("div", { class: "composer" }, pop, textarea, h("button", { class: "btn primary", onclick: submit }, "Gửi")),
    h("div", { class: "composer-note" }, "Enter để gửi · Shift+Enter xuống dòng" + (room.kind === "group" ? " · Nhắn giữa chừng thì agent đang nói sẽ nói xong, rồi group chuyển sang tin mới của bạn" : "")),
  );
}

// ------------------------------------------------------------------- modals

function openModal(title, build) {
  const close = () => modalRoot.replaceChildren();
  const error = h("div", { class: "form-error" });
  const run = async (task) => {
    error.textContent = "";
    try {
      await task();
      close();
    } catch (failure) {
      error.textContent = failure.message;
    }
  };
  const modal = h("div", { class: "modal", role: "dialog", "aria-modal": "true" }, h("h3", null, title), build({ close, run }), error);
  const scrim = h("div", { class: "scrim", onmousedown: (event) => event.target === scrim && close(), onkeydown: (event) => event.key === "Escape" && close() }, modal);
  modalRoot.replaceChildren(scrim);
  modal.querySelector("input[type=text], textarea")?.focus();
}

const field = (label, control, hint) => h("label", { class: "field" }, h("span", null, label), control, hint && h("small", null, hint));

/**
 * A model dropdown: "follow the default", the known models, and "other" with a box to type an id.
 * `inherit` is the label of the first choice. Read the choice with value().
 */
function modelPicker(current, inherit) {
  const OTHER = "__other";
  const known = state.models.some((model) => model.id === current);
  const custom = h("input", { type: "text", value: current && !known ? current : "", placeholder: "Tên model, ví dụ claude-haiku-4-5", hidden: !current || known, style: "margin-top:6px" });
  const select = h(
    "select",
    {
      onchange: () => {
        custom.hidden = select.value !== OTHER;
        if (!custom.hidden) custom.focus();
      },
    },
    h("option", { value: "", selected: !current }, inherit),
    state.models.map((model) => h("option", { value: model.id, selected: model.id === current }, `${model.name} · ${model.note} · ${model.cost}`)),
    h("option", { value: OTHER, selected: Boolean(current) && !known }, "Khác: tự nhập tên model"),
  );
  return { el: h("div", null, select, custom), value: () => (select.value === OTHER ? custom.value.trim() : select.value) };
}

/** Every agent's model in one place. */
function modelsModal() {
  openModal("Model cho từng agent", ({ close, run }) => {
    const fallback = modelPicker(state.defaultModel, "Mặc định của Claude Code");
    const agents = state.agents.filter((agent) => state.showHidden || !agent.hidden);
    const rows = agents.map((agent) => ({ agent, picker: modelPicker(agent.model ?? "", "Theo mặc định chung") }));
    const save = () =>
      run(async () => {
        if (fallback.value() !== state.defaultModel) await api("PATCH", "/api/config", { defaultModel: fallback.value() });
        for (const { agent, picker } of rows) {
          if (picker.value() !== (agent.model ?? "")) await api("PATCH", `/api/agents/${agent.id}`, { model: picker.value() });
        }
        await loadState();
      });
    return [
      field("Mặc định chung", fallback.el, "Dùng cho mọi agent không chọn model riêng. Giá ghi theo bảng giá API, cho biết model nào ăn hạn mức nhanh hơn."),
      h(
        "div",
        { class: "model-list" },
        rows.map(({ agent, picker }) => h("div", { class: "model-row" }, avatar(agent, true), h("div", { class: "model-name", title: agent.name }, agent.name), picker.el)),
      ),
      h("div", { class: "modal-actions" }, h("span", { class: "spacer" }), h("button", { class: "btn", onclick: close }, "Huỷ"), h("button", { class: "btn primary", onclick: save }, "Lưu")),
    ];
  });
}

async function clearHistory(room) {
  if (!confirm(`Xoá toàn bộ tin nhắn trong "${room.name}"?`)) return;
  await api("DELETE", `/api/rooms/${room.id}/messages`);
  state.messages.set(room.id, []);
  renderMessages();
}

function groupModal(room) {
  const chosen = new Set(room?.memberIds ?? []);
  openModal(room ? "Sửa group" : "Tạo group", ({ close, run }) => {
    const name = h("input", { type: "text", value: room?.name ?? "", placeholder: "Ví dụ: Đổi API đăng nhập" });
    const rounds = h(
      "select",
      null,
      Array.from({ length: state.maxRounds }, (_, index) => h("option", { value: String(index + 1), selected: (room?.rounds ?? 2) === index + 1 }, `${index + 1} vòng`)),
    );
    const section = (label, agents) =>
      agents.length
        ? [
            h("div", { class: "side-label" }, label),
            agents.map((agent) =>
              h(
                "label",
                null,
                h("input", { type: "checkbox", checked: chosen.has(agent.id), onchange: (event) => (event.target.checked ? chosen.add(agent.id) : chosen.delete(agent.id)) }),
                avatar(agent, true),
                h("div", { class: "row-text" }, h("div", { class: "row-name" }, agent.name), h("div", { class: "row-sub" }, agent.kind === "project" ? agent.projectPath : agent.tagline)),
              ),
            ),
          ]
        : [];
    const usable = state.agents.filter((agent) => !agent.hidden || chosen.has(agent.id));
    const save = () =>
      run(async () => {
        const body = { name: name.value, rounds: Number(rounds.value), memberIds: [...chosen] };
        const saved = room ? await api("PATCH", `/api/rooms/${room.id}`, body) : await api("POST", "/api/rooms", body);
        await loadState();
        if (!room) await openRoom(saved.id);
      });
    return [
      field("Tên group", name),
      field("Agent tham gia", h("div", { class: "picker" }, section("Vai trò", usable.filter((agent) => agent.kind === "role")), section("Project", usable.filter((agent) => agent.kind === "project")), section("Khác", usable.filter((agent) => agent.kind === "overview"))), "Agent project và Tổng Quản nói trước. Agent vai trò đọc được code của những project có agent trong group này, theo quyền bạn đặt cho từng agent."),
      field("Số vòng cho mỗi tin nhắn của bạn", rounds, "Mỗi vòng, từng agent nói một lượt. Nhiều vòng thì tranh luận sâu hơn và tốn hạn mức Claude hơn."),
      h(
        "div",
        { class: "modal-actions" },
        room &&
          h(
            "button",
            {
              class: "btn danger",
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
        room && h("button", { class: "btn", onclick: () => (close(), clearHistory(room)) }, "Xoá lịch sử"),
        h("span", { class: "spacer" }),
        h("button", { class: "btn", onclick: close }, "Huỷ"),
        h("button", { class: "btn primary", onclick: save }, room ? "Lưu" : "Tạo group"),
      ),
    ];
  });
}

function agentModal(agent) {
  const isRole = !agent || agent.kind === "role";
  openModal(agent ? `Sửa ${agent.name}` : "Tạo agent vai trò", ({ close, run }) => {
    const name = h("input", { type: "text", value: agent?.name ?? "", placeholder: "Ví dụ: QA khó tính" });
    const tagline = h("input", { type: "text", value: agent?.tagline ?? "", placeholder: "Một dòng mô tả, hiện dưới tên" });
    const persona = h("textarea", {
      value: agent?.persona ?? "",
      placeholder: isRole ? "Agent này nhìn vấn đề từ góc nào, quan tâm điều gì, tranh luận kiểu gì…" : "Điều agent nên biết về project này mà log và code không nói (tuỳ chọn).",
    });
    const model = modelPicker(agent?.model ?? "", `Theo mặc định chung (${modelLabel(state.defaultModel)})`);
    const hidden = h("input", { type: "checkbox", checked: Boolean(agent?.hidden) });
    const hasAccess = agent?.kind !== "overview";
    const current = agent?.access ?? "read";
    const access = h(
      "select",
      null,
      [
        ["none", "Chỉ chat: không đọc file"],
        ["read", "Chỉ đọc: đọc được code"],
        ["edit", "Đọc và sửa: được sửa file khi bạn nhắn riêng hoặc @gọi tên"],
      ].map(([value, label]) => h("option", { value, selected: current === value }, label)),
    );
    const save = () =>
      run(async () => {
        const body = { name: name.value, persona: persona.value, model: model.value() };
        if (hasAccess) body.access = access.value;
        if (isRole) body.tagline = tagline.value;
        if (agent) body.hidden = hidden.checked;
        if (agent) await api("PATCH", `/api/agents/${agent.id}`, body);
        else await api("POST", "/api/agents", body);
        await loadState();
      });
    return [
      field("Tên", name, agent && !isRole ? "Để trống để dùng lại tên thư mục." : null),
      isRole && field("Mô tả ngắn", tagline),
      field(isRole ? "Vai trò và cách tranh luận" : "Ghi chú cho agent", persona),
      hasAccess &&
        field(
          "Quyền với file",
          access,
          (isRole ? "Áp dụng cho các project có agent trong cùng group; nhắn riêng với agent vai trò thì không có project nào. " : "Áp dụng cho project này. ") +
            "Trong vòng tranh luận chung thì không agent nào sửa file. Không mức nào chạy được lệnh.",
        ),
      field("Model", model.el, "Model nhỏ hơn thì đỡ tốn hạn mức. Đổi model cho mọi agent cùng lúc ở mục Model cuối thanh bên."),
      agent?.kind === "project" && h("div", { class: "field" }, h("span", null, "Thư mục"), h("small", null, agent.projectPath)),
      agent && agent.kind !== "overview" && h("label", { class: "field", style: "display:flex;gap:8px;align-items:center" }, hidden, "Ẩn agent này khỏi danh sách"),
      h(
        "div",
        { class: "modal-actions" },
        agent?.kind === "role" &&
          h(
            "button",
            {
              class: "btn danger",
              onclick: () =>
                confirm(`Xoá agent "${agent.name}" và cuộc trò chuyện riêng với nó?`) &&
                run(async () => {
                  await api("DELETE", `/api/agents/${agent.id}`);
                  if (state.roomId === `dm_${agent.id}`) state.roomId = null;
                  await loadState();
                }),
            },
            "Xoá agent",
          ),
        h("span", { class: "spacer" }),
        h("button", { class: "btn", onclick: close }, "Huỷ"),
        h("button", { class: "btn primary", onclick: save }, agent ? "Lưu" : "Tạo agent"),
      ),
    ];
  });
}

// --------------------------------------------------------------- live state

async function loadState(rescan = false) {
  const data = await api("GET", `/api/state${rescan ? "?rescan" : ""}`);
  Object.assign(state, { userName: data.userName, defaultModel: data.defaultModel ?? "", models: data.models ?? [], agents: data.agents, rooms: data.rooms, maxRounds: data.maxRounds });
  state.live = new Map(data.live.map((turn) => [turn.roomId, turn]));
  if (state.roomId && !roomById(state.roomId)) state.roomId = null;
  renderSidebar();
  const room = currentRoom();
  // The composer's @ list is built from the members, so a changed roster needs a full redraw.
  const roster = room?.memberIds.join() ?? "";
  const sameRoster = main.dataset.roster === roster;
  main.dataset.roster = roster;
  if (room && main.dataset.roomId === state.roomId && sameRoster) {
    refreshHeader();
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
      .then(() => roomId && roomById(roomId) && openRoom(roomId))
      .catch(console.error);
  } else if (event.type === "state") {
    reloadSoon();
  } else if (event.type === "message") {
    const list = state.messages.get(event.roomId);
    if (list && !list.some((message) => message.id === event.message.id)) list.push(event.message);
    if (event.roomId === state.roomId) {
      renderMessages();
      const box = main.querySelector(".messages");
      if (box) box.scrollTop = box.scrollHeight;
    }
  } else if (event.type === "turn") {
    state.live.set(event.live.roomId, event.live);
    if (event.live.roomId === state.roomId) renderMessages();
  } else if (event.type === "turn_end") {
    state.live.delete(event.roomId);
    const list = state.messages.get(event.roomId);
    if (event.message && list && !list.some((message) => message.id === event.message.id)) list.push(event.message);
    const room = roomById(event.roomId);
    if (room && event.message) Object.assign(room, { lastAt: event.message.at, lastText: (event.message.text || event.message.error || "").replace(/[*_`#>|]/g, "").replace(/\s+/g, " ").trim().slice(0, 80) });
    if (event.roomId === state.roomId) renderMessages();
  } else if (event.type === "run") {
    const room = roomById(event.roomId);
    if (room) room.running = event.running;
    renderSidebar();
    if (event.roomId === state.roomId) refreshHeader();
  }
}

// The open room is in the address, so a reload or a bookmark comes back to it.
state.roomId = location.hash.slice(1) || localStorage.getItem("roomId");
renderChat();
const source = new EventSource("/api/events");
source.onmessage = (message) => onEvent(JSON.parse(message.data));
// Relative times in the sidebar go stale otherwise.
setInterval(renderSidebar, 60_000);
