export const UI_CSS = `
:root { color-scheme: light dark; --line: #d8d8d8; --muted: #6b6b6b; --accent: #b3005e; }
* { box-sizing: border-box; }
body { margin: 0; font: 14px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
header { padding: 12px 16px; border-bottom: 1px solid var(--line); display: flex; gap: 16px; align-items: baseline; }
header h1 { font-size: 15px; margin: 0; }
header .muted { color: var(--muted); }
main { display: grid; grid-template-columns: 340px 1fr; gap: 0; min-height: calc(100vh - 49px); }
aside { border-right: 1px solid var(--line); padding: 16px; overflow: auto; }
section { padding: 16px; overflow: auto; }
h2 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); margin: 0 0 8px; }
label { display: block; font-size: 12px; color: var(--muted); margin: 10px 0 4px; }
input, select, textarea, button { width: 100%; font: inherit; padding: 8px; border: 1px solid var(--line); border-radius: 4px; background: transparent; color: inherit; }
textarea { min-height: 90px; resize: vertical; }
button { cursor: pointer; margin-top: 10px; }
button.primary { border-color: var(--accent); color: var(--accent); font-weight: 600; }
button:disabled { opacity: 0.5; cursor: not-allowed; }
ul { list-style: none; margin: 0; padding: 0; }
.task { display: flex; gap: 8px; align-items: center; padding: 8px; border-bottom: 1px solid var(--line); cursor: pointer; }
.task:hover, .task.active { background: rgba(128,128,128,0.12); }
.task .obj { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.meta { color: var(--muted); font-size: 12px; }
.badge { display: inline-block; padding: 1px 6px; border: 1px solid var(--line); border-radius: 10px; font-size: 11px; }
.badge.completed { border-color: #2e7d32; color: #2e7d32; }
.badge.failed { border-color: #c62828; color: #c62828; }
.badge.cancelled, .badge.blocked { border-color: #a06a00; color: #a06a00; }
.badge.running { border-color: #1565c0; color: #1565c0; }
.row { display: flex; gap: 8px; align-items: center; }
.row button { width: auto; }
dl { display: grid; grid-template-columns: 140px 1fr; gap: 4px 12px; margin: 0 0 12px; }
dt { color: var(--muted); }
dd { margin: 0; word-break: break-all; }
pre { margin: 4px 0 12px; padding: 8px; overflow: auto; background: rgba(128,128,128,0.12); border-radius: 4px; font-size: 12px; max-height: 220px; }
.scenarios { margin-bottom: 16px; }
.scenario { display: flex; gap: 8px; align-items: center; padding: 4px 0; }
.scenario span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.scenario button { width: auto; margin: 0; padding: 4px 8px; }
.error { color: #c62828; margin-top: 8px; }
`;

export const UI_JS = `
"use strict";
var state = { repositories: [], tasks: [], selected: null, after: 0, events: [] };

function $(id) { return document.getElementById(id); }
function esc(value) {
  return String(value === null || value === undefined ? "" : value).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}
function statusClass(status) {
  if (status === "completed" || status === "failed" || status === "cancelled" || status === "blocked") return status;
  return "running";
}
async function api(path, options) {
  var response = await fetch(path, options);
  var body = await response.json().catch(function () { return null; });
  if (!response.ok) {
    var message = body && body.error ? body.error.message : response.statusText;
    throw new Error(message || "Request failed");
  }
  return body;
}
function showError(error) { $("error").textContent = error && error.message ? error.message : String(error); }

function renderRepositories() {
  var select = $("repository");
  select.innerHTML = state.repositories.map(function (repo) {
    return "<option value='" + esc(repo.root) + "'>" + esc(repo.root) + "</option>";
  }).join("");
}
function renderTasks() {
  var list = $("task-list");
  if (state.tasks.length === 0) { list.innerHTML = "<li class='meta'>No tasks yet.</li>"; return; }
  list.innerHTML = state.tasks.map(function (task) {
    return "<li class='task " + (task.id === state.selected ? "active" : "") + "' data-id='" + esc(task.id) + "'>" +
      "<span class='badge " + statusClass(task.status) + "'>" + esc(task.status) + "</span>" +
      "<span class='obj'>" + esc(task.objective) + "</span>" +
      "<span class='meta'>rev " + task.revisionCount + "</span>" +
      "</li>";
  }).join("");
}
function renderDetail(task) {
  $("detail").hidden = false;
  $("detail-title").textContent = task.id;
  var failures = task.failure ? task.failure.code + ": " + task.failure.message : "none";
  var parts = [
    "<dl>",
    "<dt>status</dt><dd><span class='badge " + statusClass(task.status) + "'>" + esc(task.status) + "</span></dd>",
    "<dt>revision</dt><dd>" + task.revisionCount + "</dd>",
    "<dt>repository</dt><dd>" + esc(task.repositoryRoot) + "</dd>",
    "<dt>objective</dt><dd>" + esc(task.objective) + "</dd>",
    "<dt>worktree</dt><dd>" + esc(task.workspace ? task.workspace.worktreePath : "not prepared") + "</dd>",
    "<dt>failure</dt><dd>" + esc(failures) + "</dd>",
    "</dl>"
  ];
  if (task.result) {
    parts.push("<h2>Result</h2><dl>");
    parts.push("<dt>worker summary</dt><dd>" + esc(task.result.workerSummary) + "</dd>");
    parts.push("<dt>verification</dt><dd>" + (task.result.verification.passed ? "passed" : "failed") + "</dd>");
    parts.push("<dt>review</dt><dd>" + (task.result.review.approved ? "approved" : "rejected") + "</dd>");
    parts.push("<dt>snapshot</dt><dd>" + esc(task.result.snapshotHash) + "</dd>");
    parts.push("<dt>diff hash</dt><dd>" + esc(task.result.diffHash) + "</dd>");
    parts.push("</dl>");
  }
  parts.push("<h2>Events (" + state.events.length + ")</h2><ul id='event-list'>");
  parts.push(state.events.map(function (event) {
    var payload = event.payload ? "<pre>" + esc(JSON.stringify(event.payload, null, 2).slice(0, 1200)) + "</pre>" : "";
    return "<li><span class='badge'>" + esc(event.type) + "</span> <span class='meta'>" + esc(event.occurredAt) + " · " + esc(event.actor) + " · rev " + event.revision + "</span>" + payload + "</li>";
  }).join(""));
  parts.push("</ul>");
  $("detail").innerHTML = "<div class='row'><h2 style='flex:1'>Task detail</h2><button id='cancel'>Cancel task</button></div>" +
    "<div id='detail-title' class='meta'></div>" + parts.join("");
  $("detail-title").textContent = task.id;
  var terminal = ["completed", "failed", "cancelled", "blocked"].indexOf(task.status) !== -1;
  var cancel = $("cancel");
  cancel.disabled = terminal || task.cancellationRequestedAt !== null;
  cancel.addEventListener("click", function () { cancelTask(task.id); });
}

async function refreshTasks() {
  var body = await api("/tasks?limit=100");
  state.tasks = body.tasks;
  renderTasks();
}
async function refreshDetail() {
  if (!state.selected) return;
  var task = await api("/tasks/" + encodeURIComponent(state.selected));
  var page = await api("/tasks/" + encodeURIComponent(state.selected) + "/events?afterSequence=" + state.after + "&limit=200");
  state.events = state.events.concat(page.events);
  if (page.events.length > 0) state.after = page.events[page.events.length - 1].sequence;
  renderDetail(task);
}
function selectTask(id) {
  state.selected = id;
  state.after = 0;
  state.events = [];
  renderTasks();
  refreshDetail().catch(showError);
}
async function submitTask() {
  $("error").textContent = "";
  var objective = $("objective").value.trim();
  if (!objective) { showError(new Error("Objective is required")); return; }
  var body = { objective: objective, repositoryRoot: $("repository").value, baseRef: $("baseRef").value.trim() || "HEAD" };
  try {
    var task = await api("/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    selectTask(task.id);
    await refreshTasks();
  } catch (error) { showError(error); }
}
async function cancelTask(id) {
  try {
    await api("/tasks/" + encodeURIComponent(id) + "/cancel", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    await refreshDetail();
  } catch (error) { showError(error); }
}

function loadScenarios() { try { return JSON.parse(localStorage.getItem("factory.scenarios") || "[]"); } catch (error) { return []; } }
function saveScenarios(list) { localStorage.setItem("factory.scenarios", JSON.stringify(list)); renderScenarios(); }
function renderScenarios() {
  var list = loadScenarios();
  $("scenarios").innerHTML = list.map(function (scenario, index) {
    return "<div class='scenario'><span title='" + esc(scenario.objective) + "'>" + esc(scenario.name) + "</span>" +
      "<button data-load='" + index + "'>Load</button><button data-delete='" + index + "'>Delete</button></div>";
  }).join("");
  Array.prototype.forEach.call($("scenarios").querySelectorAll("button[data-load]"), function (button) {
    button.addEventListener("click", function () {
      var scenario = list[Number(button.getAttribute("data-load"))];
      $("objective").value = scenario.objective;
      $("baseRef").value = scenario.baseRef;
      var option = Array.prototype.find.call($("repository").options, function (item) { return item.value === scenario.repositoryRoot; });
      if (option) $("repository").value = scenario.repositoryRoot;
    });
  });
  Array.prototype.forEach.call($("scenarios").querySelectorAll("button[data-delete]"), function (button) {
    button.addEventListener("click", function () {
      list.splice(Number(button.getAttribute("data-delete")), 1);
      saveScenarios(list);
    });
  });
}

async function init() {
  var repositories = await api("/repositories");
  state.repositories = repositories.repositories;
  renderRepositories();
  renderScenarios();
  await refreshTasks();
  $("task-list").addEventListener("click", function (event) {
    var item = event.target.closest(".task");
    if (item) selectTask(item.getAttribute("data-id"));
  });
  $("submit").addEventListener("click", submitTask);
  $("save-scenario").addEventListener("click", function () {
    var name = $("scenario-name").value.trim();
    if (!name) { showError(new Error("Scenario name is required")); return; }
    var list = loadScenarios();
    list.push({ name: name, objective: $("objective").value.trim(), repositoryRoot: $("repository").value, baseRef: $("baseRef").value.trim() || "HEAD" });
    saveScenarios(list);
    $("scenario-name").value = "";
  });
  setInterval(function () {
    refreshTasks().catch(showError);
    refreshDetail().catch(showError);
  }, 2000);
}
init().catch(showError);
`;

export const UI_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Factory Dust</title>
<link rel="stylesheet" href="/ui.css">
</head>
<body>
<header>
  <h1>Factory Dust</h1>
  <span class="muted">local task console &middot; polling every 2s &middot; loopback only</span>
</header>
<main>
  <aside>
    <h2>New task</h2>
    <label for="repository">Repository</label>
    <select id="repository"></select>
    <label for="baseRef">Base ref</label>
    <input id="baseRef" value="HEAD">
    <label for="objective">Objective</label>
    <textarea id="objective" placeholder="Describe the change precisely..."></textarea>
    <button id="submit" class="primary">Submit task</button>
    <div id="error" class="error"></div>
    <h2 style="margin-top:24px">Scenarios</h2>
    <div class="row"><input id="scenario-name" placeholder="Scenario name"><button id="save-scenario">Save</button></div>
    <div id="scenarios" class="scenarios"></div>
  </aside>
  <section>
    <h2>Tasks</h2>
    <ul id="task-list"></ul>
    <div id="detail" hidden></div>
  </section>
</main>
<script src="/ui.js"></script>
</body>
</html>
`;
