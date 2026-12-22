const loginEl = document.getElementById("login");
const appEl = document.getElementById("app");
const loginForm = document.getElementById("login-form");
const loginError = document.getElementById("login-error");
const tokenInput = document.getElementById("token");
const agentList = document.getElementById("agent-list");
const taskList = document.getElementById("task-list");
const deliveryList = document.getElementById("delivery-list");
const threadEl = document.getElementById("thread");
const threadTitle = document.getElementById("thread-title");
const threadBody = document.getElementById("thread-body");
const snippetEl = document.getElementById("snippet");
const clientSelect = document.getElementById("client");
const pulse = document.getElementById("pulse");
const liveLabel = document.getElementById("live-label");
const stuckEl = document.getElementById("stuck");
const taskCount = document.getElementById("task-count");

const state = {
  token: sessionStorage.getItem("relaywire.admin") || "",
  snapshot: null,
  selected: null,
};

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  state.token = tokenInput.value.trim();
  try {
    await loadSnapshot();
    sessionStorage.setItem("relaywire.admin", state.token);
    showApp();
  } catch (error) {
    loginError.hidden = false;
    loginError.textContent = error instanceof Error ? error.message : "Could not unlock dashboard";
  }
});

document.getElementById("copy").addEventListener("click", async () => {
  await navigator.clipboard.writeText(snippetEl.textContent || "");
});
clientSelect.addEventListener("change", renderSnippet);

if (state.token) {
  loadSnapshot()
    .then(showApp)
    .catch(() => {
      sessionStorage.removeItem("relaywire.admin");
    });
}

function showApp() {
  loginEl.hidden = true;
  appEl.hidden = false;
  render();
  connectEvents();
}

async function api(path) {
  const response = await fetch(path, {
    headers: { authorization: `Bearer ${state.token}` },
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || "Request failed");
  return data;
}

async function loadSnapshot() {
  state.snapshot = await api("/api/dashboard");
}

function connectEvents() {
  const source = new EventSource(`/api/events?token=${encodeURIComponent(state.token)}`);
  source.addEventListener("hello", () => {
    liveLabel.textContent = "Live";
  });
  source.addEventListener("relay", async () => {
    pulse.classList.remove("beat");
    void pulse.offsetWidth;
    pulse.classList.add("beat");
    await loadSnapshot();
    render();
  });
  source.onerror = () => {
    liveLabel.textContent = "Reconnecting";
  };
}

function render() {
  if (!state.snapshot) return;
  renderAgents();
  if (!state.selected && state.snapshot.tasks?.[0]) {
    state.selected = state.snapshot.tasks[0].id;
  }
  renderTasks();
  renderDeliveries();
  renderSnippet();
  renderStuck();
}

function renderAgents() {
  const agents = state.snapshot.agents || [];
  agentList.innerHTML = agents.length
    ? agents
        .map(
          (agent) => `<li>
            <div class="agent-name">${escapeHtml(agent.name)}</div>
            <div class="kind">${escapeHtml(agent.kind)} · ${escapeHtml(agent.scopes)}</div>
            <div class="when">${agent.last_seen_at ? `seen ${escapeHtml(agent.last_seen_at)}` : "not seen yet"}</div>
          </li>`,
        )
        .join("")
    : `<p class="empty">No agents yet. Run <code>npx relaywire agent add grok-bot</code>.</p>`;
}

function renderTasks() {
  const tasks = state.snapshot.tasks || [];
  taskCount.textContent = `${tasks.length} recent`;
  taskList.innerHTML = tasks.length
    ? tasks
        .map(
          (task) => `<li class="task ${state.selected === task.id ? "active" : ""}" data-id="${task.id}">
            <div class="row">
              <div class="task-title">${escapeHtml(task.title)}</div>
              <span class="badge ${escapeHtml(task.status)}">${escapeHtml(task.status)}</span>
            </div>
            <div class="meta">${escapeHtml(task.from_agent)} → ${escapeHtml(task.to_agent)} · hop ${task.hops}/${task.max_hops}</div>
          </li>`,
        )
        .join("")
    : `<p class="empty">No handoffs yet. Run <code>npx relaywire demo</code> to seed a Grok Bot → Muse thread.</p>`;
  for (const item of taskList.querySelectorAll(".task")) {
    item.addEventListener("click", () => {
      state.selected = item.getAttribute("data-id");
      renderTasks();
      renderThread();
    });
  }
  if (state.selected) renderThread();
}

function renderThread() {
  const allTasks = state.snapshot.tasks || [];
  const selected = allTasks.find((item) => item.id === state.selected);
  if (!selected) {
    threadEl.hidden = true;
    return;
  }
  const tasks = allTasks
    .filter((task) => task.thread_id === selected.thread_id)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const events = state.snapshot.events || [];
  threadEl.hidden = false;
  threadTitle.textContent = selected.title;
  threadBody.innerHTML = tasks
    .map((task) => {
      const supersededBy = allTasks.find((item) => item.supersedes_task_id === task.id);
      const taskEvents = events
        .filter((event) => event.task_id === task.id)
        .sort((a, b) => a.created_at.localeCompare(b.created_at));
      const lineage = [
        task.supersedes_task_id
          ? `supersedes <button type="button" class="task-link" data-task-id="${escapeHtml(task.supersedes_task_id)}">${escapeHtml(task.supersedes_task_id)}</button>`
          : "",
        supersededBy
          ? `superseded by <button type="button" class="task-link" data-task-id="${escapeHtml(supersededBy.id)}">${escapeHtml(supersededBy.id)}</button>`
          : "",
      ]
        .filter(Boolean)
        .join(" · ");
      const claimLine = [
        task.claim_generation ? `claim #${task.claim_generation}` : "",
        task.accepted_claim_generation != null
          ? `accepted claim #${task.accepted_claim_generation}`
          : "",
      ]
        .filter(Boolean)
        .join(" · ");
      return `<section>
        <div class="row">
          <strong>${escapeHtml(task.from_agent)} → ${escapeHtml(task.to_agent)}</strong>
          <span class="badge ${escapeHtml(task.status)}">${escapeHtml(task.status)}</span>
        </div>
        <p class="meta"><span class="badge task-id">${escapeHtml(task.id)}</span> hop ${task.hops}/${task.max_hops}${claimLine ? ` · ${escapeHtml(claimLine)}` : ""}</p>
        ${lineage ? `<p class="meta">${lineage}</p>` : ""}
        <p>${escapeHtml(task.body)}</p>
        ${task.payload_json ? `<p class="meta">payload</p><pre>${escapeHtml(pretty(task.payload_json))}</pre>` : ""}
        ${task.result_json ? `<p class="meta">result</p><pre>${escapeHtml(pretty(task.result_json))}</pre>` : ""}
        ${task.error ? `<p class="error">${escapeHtml(task.error)}</p>` : ""}
        ${taskEvents.length ? `<ul class="events">${taskEvents.map((event) => renderEvent(event)).join("")}</ul>` : ""}
      </section>`;
    })
    .join("");
  for (const link of threadBody.querySelectorAll(".task-link")) {
    link.addEventListener("click", () => {
      state.selected = link.getAttribute("data-task-id");
      renderTasks();
    });
  }
}

function renderEvent(event) {
  let data = {};
  try {
    data = JSON.parse(event.data_json || "{}");
  } catch {
    data = {};
  }
  const rejected =
    event.type === "task.completion_rejected" || event.type === "task.stale_write_rejected";
  const detail = rejected
    ? ` · rejected${data.reason ? ` (${escapeHtml(data.reason)})` : ""}${data.active_claim_generation != null ? ` · active claim #${escapeHtml(data.active_claim_generation)}` : ""}${data.attempted_by ? ` · attempted by ${escapeHtml(data.attempted_by)}` : ""}`
    : event.type === "task.claimed" && data.claim_generation != null
      ? ` · claim #${escapeHtml(data.claim_generation)}`
      : event.type === "task.completed" && data.accepted_claim_generation != null
        ? ` · accepted claim #${escapeHtml(data.accepted_claim_generation)}`
        : "";
  return `<li class="event${rejected ? " rejected" : ""}">
    <span class="badge task-id">${escapeHtml(event.task_id || "")}</span>
    <span>${escapeHtml(event.type)}</span>
    <span class="when">${escapeHtml(event.agent || "")} · ${escapeHtml(event.created_at)}${detail}</span>
  </li>`;
}

function renderDeliveries() {
  const deliveries = state.snapshot.deliveries || [];
  deliveryList.innerHTML = deliveries.length
    ? deliveries
        .map(
          (item) => `<li>
            <div class="row">
              <span>${escapeHtml(item.event)}</span>
              <span class="badge ${item.ok ? "done" : "failed"}">${item.ok ? "delivered" : "retry"}</span>
            </div>
            <div class="kind">${escapeHtml(item.target_agent)} · attempt ${item.attempt}</div>
            <div class="when">${escapeHtml(item.last_error || item.url)}</div>
          </li>`,
        )
        .join("")
    : `<p class="empty">No webhook deliveries yet. Add an agent with <code>--webhook</code> to wake it.</p>`;
}

function renderStuck() {
  const stuck = state.snapshot.stuck || [];
  if (!stuck.length) {
    stuckEl.hidden = true;
    return;
  }
  stuckEl.hidden = false;
  stuckEl.textContent = `${stuck.length} claimed task(s) passed lease expiry and will return to queued.`;
}

function renderSnippet() {
  const origin = window.location.origin;
  const mcp = `${origin}/mcp`;
  const snippets = {
    cursor: `{
  "mcpServers": {
    "relaywire": {
      "url": "${mcp}",
      "headers": { "Authorization": "Bearer AGENT_TOKEN" }
    }
  }
}`,
    grok: `{
  "name": "relaywire",
  "url": "${mcp}",
  "headers": { "Authorization": "Bearer AGENT_TOKEN" }
}`,
    claude: `{
  "mcpServers": {
    "relaywire": {
      "command": "npx",
      "args": ["relaywire", "mcp-stdio", "--url", "${origin}", "--token", "AGENT_TOKEN"]
    }
  }
}`,
    codex: `[mcp_servers.relaywire]
url = "${mcp}"
bearer_token_env_var = "RELAYWIRE_TOKEN"`,
    chatgpt: `Remote MCP connector
URL: ${mcp}
Authorization: Bearer AGENT_TOKEN`,
    openclaw: `{
  "mcp": {
    "relaywire": {
      "url": "${mcp}",
      "headers": { "Authorization": "Bearer AGENT_TOKEN" }
    }
  }
}`,
    generic: `POST ${mcp}
Authorization: Bearer AGENT_TOKEN
Content-Type: application/json`,
  };
  snippetEl.textContent = snippets[clientSelect.value] || snippets.generic;
}

function pretty(value) {
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
