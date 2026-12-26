export function chatPage(maxMessageLength: number) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Chat · 66</title>
  <link rel="stylesheet" href="/chat.css">
  <script src="/chat.js" defer></script>
</head>
<body>
  <header class="top">
    <div class="top-inner">
      <div class="identity"><span class="mark" aria-label="66">66</span><h1>Chat</h1></div>
      <a class="export" href="/api/chat/export">Export chat</a>
    </div>
  </header>
  <main>
    <div id="earlier" class="earlier" hidden>Earlier messages are available in the chat export.</div>
    <div id="empty" class="empty" hidden>
      <h2>Start a conversation</h2>
      <p>Your messages are saved on this machine.</p>
    </div>
    <ol id="messages" aria-label="Conversation"></ol>
    <article id="streaming" class="message assistant" hidden>
      <div class="speaker">66</div>
      <p id="partial"></p>
    </article>
  </main>
  <footer>
    <div class="composer">
      <p id="status" role="status">Connecting…</p>
      <form>
        <label class="sr-only" for="prompt">Message</label>
        <textarea id="prompt" rows="2" maxlength="${maxMessageLength}" placeholder="Write a message…" required></textarea>
        <button type="submit" disabled>Send</button>
      </form>
    </div>
  </footer>
</body>
</html>`;
}

export const chatStyle = `
:root {
  color-scheme: light;
  font: 16px/1.55 ui-sans-serif, system-ui, sans-serif;
  color: #211e1a;
  background: #faf8f3;
  --ink: #211e1a;
  --muted: #645c51;
  --line: #ded8cd;
  --brand: #254334;
  --measure: 46rem;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; min-height: 100dvh; display: flex; flex-direction: column; }
.top { border-bottom: 1px solid var(--line); background: #f5f1e8; padding: 0 1rem; }
.top-inner {
  max-width: 62rem; min-height: 4.75rem; margin: auto;
  display: flex; align-items: center; justify-content: space-between; gap: 1rem;
}
.identity { display: flex; align-items: center; gap: .9rem; }
.mark {
  background: var(--brand); color: white; display: grid; place-items: center;
  width: 2.25rem; height: 2.25rem; border-radius: .45rem; font: bold 1.25rem Georgia, serif;
}
h1 { font-size: 1rem; margin: 0; font-weight: 650; }
.export { color: var(--brand); padding: .65rem 0 .65rem .5rem; text-underline-offset: .2rem; font-size: .875rem; }
main { flex: 1; width: min(100%, var(--measure)); margin: auto; padding: 2rem 1rem; }
.empty { margin: clamp(2rem, 10vh, 7rem) 0; }
h2 { font: 400 clamp(2rem, 5vw, 3rem)/1.1 Georgia, serif; margin: 0 0 .75rem; }
.empty p, .earlier, .note { color: var(--muted); }
.earlier { font-size: .875rem; margin-bottom: 1rem; }
ol { list-style: none; margin: 0; padding: 0; }
.message { padding: 1rem 1.1rem; margin: 0 0 1rem; }
.user { background: #ebefe7; border-radius: .85rem; width: fit-content; max-width: 100%; margin-left: auto; }
.assistant { padding-left: 0; }
.speaker { color: var(--brand); font-size: .8rem; font-weight: 700; }
.message p { white-space: pre-wrap; overflow-wrap: anywhere; margin: .35rem 0 0; }
.note { display: block; margin-top: .4rem; }
footer { position: sticky; bottom: 0; padding: 0 1rem max(1rem, env(safe-area-inset-bottom)); background: #faf8f3; }
.composer { max-width: calc(var(--measure) - 2rem); margin: auto; }
#status { color: var(--muted); min-height: 1.5rem; font-size: .875rem; margin: 0 0 .4rem; }
form {
  display: flex; gap: .5rem; align-items: end; padding: .5rem;
  background: #fffefa; border-radius: 1rem; box-shadow: 0 0 0 1px var(--line), 0 6px 22px #211e1a12;
}
textarea {
  flex: 1; min-width: 0; padding: .6rem; border: 0; background: transparent;
  color: var(--ink); font: inherit; resize: vertical; min-height: 3rem; max-height: 30vh;
  border-radius: .5rem;
}
button {
  cursor: pointer; border: 0; border-radius: .5rem; padding: .65rem 1rem;
  min-height: 2.75rem; background: var(--brand); color: white; font: inherit; font-weight: 650;
  transition: background-color 150ms, scale 150ms;
}
button:enabled:hover { background: #172f22; }
button:enabled:active { scale: .96; }
button:disabled { cursor: default; background: #dedfd8; color: #514e46; }
:focus-visible { outline: 2px solid #366044; outline-offset: 3px; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); }
@media (prefers-reduced-motion: reduce) { button { transition: none; } }
`;

export const chatScript = `
const form = document.querySelector("form");
const prompt = document.querySelector("#prompt");
const send = document.querySelector("button");
const messages = document.querySelector("#messages");
const empty = document.querySelector("#empty");
const earlier = document.querySelector("#earlier");
const streaming = document.querySelector("#streaming");
const partial = document.querySelector("#partial");
const status = document.querySelector("#status");

let connected = false;
let sending = false;
let notice = "";
let pending;
let progress = { status: "idle", partial: "" };

function updateStatus() {
  send.disabled = !connected || sending || progress.status === "running";
  if (!connected) status.textContent = "Connecting to chat…";
  else if (notice) status.textContent = notice;
  else if (sending) status.textContent = "Sending…";
  else if (progress.status === "running") status.textContent = "66 is replying…";
  else if (progress.status === "interrupted") status.textContent = "The reply was interrupted by a restart. Send a message to continue.";
  else if (progress.status === "failed") status.textContent = "66 couldn’t finish the reply. Send a message to try again.";
  else status.textContent = "";
}

function keepScroll(update) {
  const page = document.scrollingElement;
  const atBottom = page.scrollHeight - page.scrollTop - page.clientHeight < 120;
  update();
  if (atBottom) page.scrollTop = page.scrollHeight;
}

const events = new EventSource("/api/chat/events");
events.addEventListener("transcript", (event) => {
  const snapshot = JSON.parse(event.data);
  keepScroll(() => {
    messages.replaceChildren(...snapshot.messages.map((message) => {
      const item = document.createElement("li");
      item.className = "message " + message.role;
      const speaker = document.createElement("div");
      speaker.className = "speaker";
      speaker.textContent = message.role === "user" ? "You" : "66";
      const text = document.createElement("p");
      text.textContent = message.text;
      item.append(speaker, text);
      if (message.incomplete) {
        const note = document.createElement("small");
        note.className = "note";
        note.textContent = "Incomplete reply";
        item.append(note);
      }
      return item;
    }));
    empty.hidden = snapshot.messages.length > 0;
    earlier.hidden = !snapshot.earlier;
  });
});
events.addEventListener("progress", (event) => {
  const next = JSON.parse(event.data);
  if (next.status === "running") notice = "";
  connected = true;
  progress = next;
  keepScroll(() => {
    partial.textContent = progress.partial;
    streaming.hidden = !progress.partial;
    updateStatus();
  });
});
events.onerror = () => {
  connected = false;
  updateStatus();
};

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = prompt.value.trim();
  if (send.disabled || !text) return;
  if (pending?.text !== text) pending = { text, requestId: crypto.randomUUID() };

  sending = true;
  notice = "";
  updateStatus();
  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(pending),
    });
    if (response.ok) {
      pending = undefined;
      if (prompt.value.trim() === text) prompt.value = "";
    } else if (response.status === 409) {
      notice = "The previous turn is still running.";
    } else {
      notice = "Couldn’t send the message. Try again.";
    }
  } catch {
    notice = "Connection lost while sending. Send again to check delivery.";
  } finally {
    sending = false;
    updateStatus();
  }
});
`;
