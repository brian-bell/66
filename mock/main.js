import "@fontsource-variable/inter";
import "./style.css";
import { sunrise } from "./scene";
import {
  createElement,
  PanelLeft,
  MessageCircle,
  Repeat2,
  Activity,
  Plus,
  Settings2,
  Sunrise,
  CodeXml,
  Mail,
  CalendarDays,
  GitPullRequest,
  ArrowUp,
  ChevronRight,
  ChevronDown,
  Ellipsis,
  SquarePen,
  X,
  Play,
  Menu,
  Settings,
  ArrowUpRight,
  Check,
  History,
} from "lucide";
const icons = {
  PanelLeft,
  MessageCircle,
  Repeat2,
  Activity,
  Plus,
  Settings2,
  Sunrise,
  CodeXml,
  Mail,
  CalendarDays,
  GitPullRequest,
  ArrowUp,
  ChevronRight,
  ChevronDown,
  Ellipsis,
  SquarePen,
  X,
  Play,
  Menu,
  Settings,
  ArrowUpRight,
  Check,
  History,
};
const icon = (name) =>
  createElement(icons[name], { "aria-hidden": "true" }).outerHTML;
const $ = (s) => document.querySelector(s);
const esc = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;");
const button = (id, label, cls = "", title = "") =>
  `<button type="button" data-action="${id}" class="${cls}" ${title ? 'aria-label="' + title + '" title="' + title + '"' : ""}>${label}</button>`;
const tool = (id, name, title, cls = "") =>
  button(id, icon(name), "tool " + cls, title);
const dialog = $("dialog");
const groups = [
  [
    "Calendar",
    "3 meetings today",
    "Your first meeting is Design sync at 9:30 AM.",
    [
      [
        "Design sync",
        "9:30 – 10:00 AM · Work",
        "Walk through the mobile navigation with Maya.",
      ],
      [
        "Engineering standup",
        "11:00 – 11:15 AM · Work",
        "Share progress on the website release.",
      ],
      [
        "Product review",
        "2:00 – 3:00 PM · Work",
        "Review the launch checklist with the team.",
      ],
    ],
  ],
  [
    "Gmail",
    "2 emails need a reply",
    "Maya Chen about launch timing and Alex Kim about the API.",
    [
      [
        "Launch timing",
        "Maya Chen · 7:42 AM",
        "Can we still launch on Thursday?",
        "Thursday still works for me. Let’s confirm after product review today.",
      ],
      [
        "API documentation",
        "Alex Kim · 7:15 AM",
        "Could you check the API examples this afternoon?",
        "I can review the examples after 3 PM and send you notes.",
      ],
    ],
  ],
  [
    "GitHub",
    "2 pull requests to review",
    "One in website and one in api.",
    [
      [
        "#128 · Simplify header navigation",
        "website · Direct request",
        "Maya removed the nested menu. All checks passed.",
      ],
      [
        "#84 · Add pagination to search",
        "api · Team request",
        "Alex added cursor pagination. All checks passed.",
      ],
    ],
  ],
];
const logos = [icon("CalendarDays"), icon("Mail"), icon("GitPullRequest")];
const jersey = '<img class="jersey" src="/66.svg" alt="66">';

const seed = {
  threads: [
    ["Morning briefing", "Sunrise"],
    ["Fix navigation test", "CodeXml"],
    [
      "Launch follow-up",
      "Mail",
      "Maya asked about Thursday’s launch. Want me to suggest a reply?",
    ],
    [
      "Weekly review",
      "CalendarDays",
      "You had 12 meetings last week. Friday was your quietest day.",
    ],
    [
      "API pull requests",
      "GitPullRequest",
      "Alex requested a team review on #84.",
    ],
  ],
  recent: [],
  messages: {},
  current: 0,
  routines: [
    {
      thread: 0,
      time: "08:00",
      days: "Weekdays",
      zone: "America/Los_Angeles",
      query: "in:inbox newer_than:1d",
      calendar: "Work + Personal",
      enabled: true,
      task: "Brief me on my calendar, emails needing replies and GitHub review requests.",
    },
  ],
  jobs: [
    {
      thread: 1,
      task: "Fix the failing navigation test in website.",
      status: "Ready for review",
    },
  ],
  runs: [0],
};
const state =
  JSON.parse(localStorage.getItem("66-demo") || "null") ||
  structuredClone(seed);
let page = "Chat",
  draft = {},
  drawer = false,
  collapsed = false;
const current = () => state.current;
const thread = () => state.threads[current()];
const save = () => localStorage.setItem("66-demo", JSON.stringify(state));
const schedule = (r) =>
  r.days +
  " at " +
  new Date("2026-06-24T" + r.time).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
const row = (action, mark, title, desc = "", end = icon("ChevronRight")) =>
  button(
    action,
    `${mark}<span class="details"><strong>${esc(title)}</strong><small>${esc(desc)}</small></span>${end}`,
    "row",
  );
const chip = (action, name, label) =>
  button(action, icon(name) + label, "chip");
const heading = (title, action = "") =>
  `<div class="heading"><h2>${esc(title)}</h2>${action}</div>`;
const jobText = {
  "Ready for review":
    "Navigation test fixed. All 18 tests passed. Review the diff in T3 before publishing.",
  Running: "Running tests in T3…",
  Cancelled: "The T3 job was cancelled.",
  Preview: "Review the task and limits before starting.",
};
function jobCard(j) {
  const i = state.jobs.indexOf(j);
  return `<article><small>website · main @ a71ce49 · T3</small><h3>${esc(j.task)}</h3><p>${jobText[j.status]}</p>${button("job:" + i, j.status === "Running" ? "View running job" : j.status === "Preview" ? "Review job" : j.status === "Cancelled" ? "View details" : "Review in T3 " + icon("ArrowUpRight"), "primary")}</article>`;
}
function briefing() {
  return `<canvas aria-label="Sunrise over Pittsburgh and the Allegheny River"></canvas>
 <h2>Good morning, Brian.</h2>
 <p>Here’s your briefing for Wednesday, June 24.</p>
 <section class="summary">${groups.map(([, title, desc], i) => row("group:" + i, logos[i], title, desc)).join("")}</section>
 <div class="chips">${chip("ask:0", "CalendarDays", "Schedule")}${chip("ask:1", "Mail", "Draft replies")}${chip("ask:2", "GitPullRequest", "View PRs")}</div>`;
}
function chat() {
  const messages = state.messages[current()] || [];
  return `${current() === 0 ? briefing() : thread()[2] ? "<p>" + esc(thread()[2]) + "</p>" : !messages.length && current() !== 1 ? `<div class="empty"><h2>How can I help?</h2><div class="chips">${chip("ask:0", "CalendarDays", "Schedule")}${chip("code", "CodeXml", "Fix navigation test")}</div></div>` : ""}
 ${current() === 1 ? jobCard(state.jobs[0]) : ""}
 ${messages.map((m) => (m.job != null ? jobCard(state.jobs[m.job]) : m.group != null ? group(m.group) : `<p class="${m.user ? "user" : "answer"}">${esc(m.text)}</p>`)).join("")}`;
}
function group(i) {
  return `<article><h3>${logos[i]}${groups[i][0]}</h3>${groups[i][3].map(([title, desc], k) => row("source:" + i + "," + k, "", title, desc)).join("")}</article>`;
}
function workspace() {
  if (page === "Chat") return chat();
  if (page === "Routines")
    return state.routines
      .map(
        (r, i) =>
          `<article>${row("edit:" + i, icon(state.threads[r.thread][1]), state.threads[r.thread][0], schedule(r) + " · " + r.zone + " · " + (r.enabled ? "Enabled" : "Paused"))}<p>${esc(r.task)}</p><div class="chips">${chip("run:" + i, "Play", "Run once")}${chip("open:" + r.thread, "MessageCircle", "Open chat")}${button("toggle:" + i, r.enabled ? "Pause" : "Enable", "chip")}</div></article>`,
      )
      .join("");
  return (
    state.jobs
      .map((j, i) =>
        row("job:" + i, icon("CodeXml"), j.task, "T3 · " + j.status),
      )
      .reverse()
      .join("") +
    state.runs
      .map((i) =>
        row(
          "open:" + i,
          icon("Check"),
          state.threads[i][0],
          "Routine · Succeeded · $0.02",
        ),
      )
      .join("") +
    row("failure", icon("Mail"), "Gmail sync", "Yesterday · Failed")
  );
}
function navigationBar(title) {
  const leading = button("panel", icon("Menu") + jersey, "tool expand", "Open sidebar");
  const center = page === "Chat"
    ? button("history", "<span>" + esc(title) + "</span>" + icon("ChevronDown"), "title")
    : "<h1>" + page + "</h1>";
  let actions = "";
  if (page === "Chat") {
    actions = tool("new", "SquarePen", "New chat", "mobile") + tool("more", "Ellipsis", "Conversation options");
  } else if (page === "Routines") {
    actions = button("edit:new", icon("Plus") + "<span>New routine</span>", "primary", "New routine");
  }
  return `<header>${leading}${center}<div class="right">${actions}</div></header>`;
}

function render(bottom = false) {
  state.recent ??= [];
  if (page === "Chat")
    state.recent = [current(), ...state.recent.filter((i) => i !== current())];
  const order = [...new Set([...state.recent, ...state.threads.keys()])];
  save();
  const tabs = `${["Chat", "Routines", "Activity"].map((p, i) => button(p, icon(["MessageCircle", "Repeat2", "Activity"][i]) + p + (i === 2 && state.jobs.some((j) => j.status === "Ready for review") ? "<i></i>" : ""), p === page ? "active" : "")).join("")}`;
  const title = page === "Chat" ? thread()[0] : page;
  document.title = "66 · " + title;
  $("#shell").className =
    (drawer ? "drawer " : "") + (collapsed ? "collapsed" : "");
  $("#shell").innerHTML =
    `<aside><div class="brand">${jersey}${tool("panel", "PanelLeft", "Close sidebar")}</div>
 ${button("new", icon("SquarePen") + "New chat", "new")}
 <nav>${tabs}</nav>
 <div class="recent"><label>Recent chats</label>${order
   .map((i) => {
     const [t, n] = state.threads[i];
     return button(
       "open:" + i,
       icon(n) + "<span>" + esc(t) + "</span>",
       page === "Chat" && i === current() ? "selected" : "",
     );
   })
   .join("")}</div>
 ${button("settings", '<span class="avatar">B</span><span>Brian<small><i></i>Mint online</small></span>' + icon("Settings"), "account")}</aside>
 ${button("panel", "", "shade", "Close menu")}
 <main>${navigationBar(title)}
 <div class="scroll ${page === "Chat" ? "" : "list"}"><div class="wrap">${workspace()}</div></div>
 ${page === "Chat" ? `<footer><form id="chat">${tool("tools", "Plus", "Add context")}<textarea aria-label="Message 66" rows="1" placeholder="Message 66…">${esc(draft[current()] || "")}</textarea><button aria-label="Send message" class="send">${icon("ArrowUp")}</button></form></footer>` : ""}<nav class="tabs">${tabs}</nav></main>`;
  const canvas = $("canvas");
  if (canvas) sunrise(canvas);
  if (bottom && page === "Chat" && state.messages[current()]?.length)
    $(".scroll").scrollTop = $(".scroll").scrollHeight;
}
function modal(title, content) {
  dialog.innerHTML = heading(title, tool("close", "X", "Close")) + content;
  if (!dialog.open) dialog.showModal();
}
function open(i) {
  state.current = i;
  page = "Chat";
  drawer = false;
  render(true);
}
function add(m, i = current()) {
  (state.messages[i] ??= []).push(m);
}
function send(text) {
  if (!text.trim()) return;
  if (thread()[0] === "New chat") thread()[0] = text.slice(0, 40);
  add({ text, user: true });
  draft[current()] = "";
  if (/fix|code|test|implement/i.test(text)) {
    state.jobs.push({ task: text, thread: current(), status: "Preview" });
    add({ job: state.jobs.length - 1 });
  } else if (/draft|repl/i.test(text)) {
    add({
      text: groups[1][3]
        .map(([, d, , reply]) => d.split(" ·")[0] + "\n" + reply)
        .join("\n\n"),
    });
  } else if (/next|conflict/i.test(text))
    add({ text: "Design sync is next at 9:30 AM. No meetings overlap today." });
  else if (/calendar|meeting|schedule/i.test(text)) add({ group: 0 });
  else if (/mail|inbox/i.test(text)) add({ group: 1 });
  else if (/pr\b|prs|pull request|github/i.test(text)) add({ group: 2 });
  else
    add({
      text: "This prototype uses sample data. Try “What’s my next meeting?”, “Draft replies” or “Fix the failing navigation test in website.”",
    });
  render(true);
}
function edit(i) {
  const r = state.routines[i] || {
    ...seed.routines[0],
    task: "",
    enabled: false,
  };
  const field = (name, label, value, type = "text") =>
    `<label>${label}<input name="${name}" value="${esc(value)}" type="${type}" required></label>`;
  modal(
    i === "new" ? "New routine" : "Edit routine",
    `<form id="routine" data-index="${i}">${field("title", "Name", state.threads[r.thread]?.[0] && i !== "new" ? state.threads[r.thread][0] : "")}${field("task", "Instructions", r.task)}
 <label>Repeat<select name="days">${["Weekdays", "Daily", "Mondays"].map((d) => `<option ${r.days === d ? "selected" : ""}>${d}</option>`).join("")}</select></label>${field("time", "Time", r.time, "time")}${field("zone", "Time zone", r.zone)}${field("calendar", "Calendars", r.calendar)}${field("query", "Gmail query", r.query)}<p>Delivery to this routine’s chat · Read only</p><button class="primary">${i === "new" ? "Create paused routine" : "Save changes"}</button></form>`,
  );
}
const timers = new Map();
function finish(j) {
  clearTimeout(timers.get(j));
  timers.set(
    j,
    setTimeout(() => {
      if (j.status !== "Running") return;
      j.status = "Ready for review";
      save();
      if (dialog.open && dialog.dataset.job === String(state.jobs.indexOf(j)))
        job(state.jobs.indexOf(j));
      if (
        page === "Activity" ||
        (page === "Chat" && current() === j.thread && !$("textarea:focus"))
      )
        render(true);
    }, 12000),
  );
}
function job(i) {
  const j = state.jobs[i];
  modal(
    j.status,
    `<p>${esc(j.task)}</p><small>website · main @ a71ce49 · T3 Code</small><p>Project subscription · 15 minute limit · No push or publish</p><p>${jobText[j.status]}</p>
 ${j.status === "Ready for review" ? '<pre>T3 preview · navigation.test.ts\n\n− getByText("Menu")\n+ getByLabelText("Open menu")\n\n18 passed · 0 failed</pre>' + button("iterate:" + i, "Request another iteration", "primary") : j.status === "Running" ? button("cancel:" + i, "Cancel job", "primary") : button("start:" + i, "Start job", "primary")}
 ${button("open:" + j.thread, "Open chat", "chip")}`,
  );
  dialog.dataset.job = i;
}
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-action]");
  if (!el) return;
  const [a, k] = el.dataset.action.split(":"),
    i = Number(k);
  dialog.close();
  delete dialog.dataset.job;
  if (a === "close") return;
  if (a === "panel") {
    if (matchMedia("(max-width: 760px)").matches) drawer = !drawer;
    else collapsed = !collapsed;
    $("#shell").classList.toggle("drawer", drawer);
    $("#shell").classList.toggle("collapsed", collapsed);
    if ($("canvas")) sunrise($("canvas"));
    return;
  }
  if (["Chat", "Routines", "Activity"].includes(a)) {
    drawer = false;
    page = a;
    return render(a === "Chat");
  }
  if (a === "new") {
    state.threads.push(["New chat", "MessageCircle"]);
    open(state.threads.length - 1);
    $("textarea").focus();
    return;
  }
  if (a === "open") return open(i);
  if (a === "history")
    return modal(
      "Conversations",
      state.threads.map(([t, n], j) => row("open:" + j, icon(n), t)).join(""),
    );
  if (a === "more") {
    const r = state.routines.findIndex((r) => r.thread === current());
    return modal(
      "Conversation",
      (r >= 0
        ? row(
            "edit:" + r,
            icon("Settings2"),
            "Edit routine",
            schedule(state.routines[r]),
          ) + row("run:" + r, icon("Play"), "Run once")
        : "") +
        row("rename", icon("SquarePen"), "Rename chat") +
        row("history", icon("History"), "Chat history"),
    );
  }
  if (a === "rename")
    return modal(
      "Rename chat",
      `<form id="rename"><input aria-label="Chat name" required value="${esc(thread()[0])}"><button class="primary">Save</button></form>`,
    );
  if (a === "group") return modal(groups[i][0], group(i));
  if (a === "source") {
    const [g, s] = k.split(","),
      [t, d, b, reply] = groups[g][3][s];
    return modal(
      t,
      `<small>${d}</small><p>${b}</p>${reply ? "<h3>Suggested reply</h3><p>" + reply + "</p>" : ""}${button("group:" + g, "Back to " + groups[g][0], "chip")}`,
    );
  }
  if (a === "ask")
    return send(["Show my schedule", "Draft replies", "Show GitHub PRs"][i]);
  if (a === "code") return send("Fix the failing navigation test in website.");
  if (a === "tools")
    return modal(
      "Add context",
      groups.map(([n], j) => row("context:" + j, logos[j], n)).join("") +
        row("context:3", icon("CodeXml"), "website · T3"),
    );
  if (a === "context") {
    const input = $("textarea");
    input.value += ["Calendar: ", "Gmail: ", "GitHub: ", "Code in website: "][
      i
    ];
    draft[current()] = input.value;
    input.focus();
    return;
  }
  if (a === "edit") return edit(k);
  const r = state.routines[i];
  if (a === "toggle") {
    r.enabled = !r.enabled;
    return render();
  }
  if (a === "run") {
    state.runs.unshift(r.thread);
    add({ text: "Run complete · " + r.task }, r.thread);
    if (r.thread === 0 || /calendar|meeting/i.test(r.task))
      add({ group: 0 }, r.thread);
    if (r.thread === 0 || /mail|reply/i.test(r.task))
      add({ group: 1 }, r.thread);
    if (r.thread === 0 || /github|pr/i.test(r.task))
      add({ group: 2 }, r.thread);
    return open(r.thread);
  }
  if (a === "job") return job(i);
  const j = state.jobs[i];
  if (a === "start" || a === "cancel") {
    j.status = a === "start" ? "Running" : "Cancelled";
    if (a === "start") finish(j);
    else clearTimeout(timers.get(j));
    render(true);
    return job(i);
  }
  if (a === "iterate") {
    draft[j.thread] = "Code in website: ";
    open(j.thread);
    $("textarea").focus();
    return;
  }
  if (a === "failure")
    return modal(
      "Gmail unavailable",
      "<p>Yesterday’s search timed out. Calendar and GitHub results were delivered. Today’s Gmail search succeeded.</p>" +
        button("group:1", "View latest results", "primary"),
    );
  if (a === "settings")
    return modal(
      "66 prototype",
      "<p>Mint · Simulated connection</p><p>All messages, sources, schedules and coding jobs are simulated in this browser. No external actions are taken.</p>" +
        button("confirm", "Reset demo data", "chip"),
    );
  if (a === "confirm")
    return modal(
      "Clear local demo changes?",
      button("reset", "Reset demo", "primary"),
    );
  if (a === "reset") {
    localStorage.removeItem("66-demo");
    location.reload();
  }
});
document.addEventListener("submit", (e) => {
  e.preventDefault();
  const form = e.target;
  if (form.id === "chat") return send($("textarea").value);
  if (form.id === "rename") {
    thread()[0] = form.querySelector("input").value;
    dialog.close();
    return render();
  }
  const { title, ...data } = Object.fromEntries(new FormData(form));
  let r = state.routines[form.dataset.index];
  if (!r) {
    r = { enabled: false, thread: state.threads.length };
    state.threads.push([title, "Repeat2"]);
    state.routines.push(r);
  }
  Object.assign(r, data);
  state.threads[r.thread][0] = title;
  dialog.close();
  render();
});
document.addEventListener("input", (e) => {
  if (e.target.matches("textarea")) {
    draft[current()] = e.target.value;
    e.target.style.height = "auto";
    e.target.style.height = e.target.scrollHeight + "px";
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && drawer && !dialog.open) $(".shade").click();
  if (
    e.key === "Enter" &&
    !e.shiftKey &&
    !e.isComposing &&
    e.target.matches("textarea") &&
    matchMedia("(pointer:fine)").matches
  ) {
    e.preventDefault();
    send(e.target.value);
  }
});
dialog.onclick = (e) => {
  if (
    e.target === dialog &&
    (e.clientX < dialog.offsetLeft ||
      e.clientX > dialog.offsetLeft + dialog.offsetWidth ||
      e.clientY < dialog.offsetTop ||
      e.clientY > dialog.offsetTop + dialog.offsetHeight)
  )
    dialog.close();
};
window.onresize = () => {
  if ($("canvas")) sunrise($("canvas"));
};
state.jobs.filter((j) => j.status === "Running").forEach(finish);
render(true);
