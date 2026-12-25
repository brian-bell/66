# Phase 1 · Chat and persistence

Build one owner-only chat that streams through Cloudflare AI Gateway and resumes the same Pi conversation after the process restarts.

## Foundation

- Node 24 LTS, TypeScript, Fastify, and one Node process. CI installs the lockfile, checks types, runs the offline tests, and builds the compiled service.
- Pi Durable, Pi AI, and Chord are pinned together at 1.11.0. The session module wraps opening, submitting, watching, resuming, and closing a SQLite-backed Pi conversation. The offline test backs up a live SQLite store, opens the snapshot, and checks conversation identity, history, and submission deduplication. [Pi Durable persistence and recovery](https://docs.earendil.com/pi/latest/durable#persist-and-resume)
- The systemd unit defines a dedicated account and a private state directory. On the Mint host, verify the Node executable path, service startup, and directory ownership before storing real conversations.

## Implementation order

1. **Gateway provider.** Register one explicitly configured Cloudflare model with Pi AI's OpenAI-compatible chat completions adapter. Require the account ID, gateway ID, model ID, and a scoped API token. Use the account REST endpoint at `https://api.cloudflare.com/client/v4/accounts/<account-id>/ai/v1`, set `cf-aig-gateway-id`, and disable caching and payload logging. Apply bounded turn, time, and token limits. Test streaming and a harmless simulated tool call with synthetic inputs and confirm routing and provider retention settings before using personal data. [Cloudflare AI Gateway REST API](https://developers.cloudflare.com/ai-gateway/usage/rest-api/)
2. **Runtime ownership and recovery.** Open `pi.sqlite` under the service state directory from the application entry point. Enforce one writer per store across boot and local development. Register the model and extensions before opening the harness. Reopen the existing root conversation, call `resume()`, and close the harness during service shutdown. Treat a failed harness as a service failure so systemd can restart it. Keep Pi as the transcript source of truth.
3. **Owner-only HTTP.** Add authentication, a canonical origin, and CSRF protection before adding chat routes. Require authentication for transcript reads, submissions, and SSE. Use a server-rendered chat page and a bounded submission endpoint. Generate a request ID on the client for each turn and reuse it on retries. Keep logs free of prompts, replies, cookies, and credentials.
4. **Streaming and reconnect.** Map the Pi watch into an initial transcript snapshot and subsequent SSE updates. Make persisted entries authoritative on reconnect, distinguish committed messages from transient progress, and show queued, running, interrupted, failed, and completed turns accurately. Close each watch when its client disconnects, and use a fresh snapshot on reconnect.
5. **Backups and upgrades.** Add an encrypted SQLite backup and restore procedure using SQLite's backup API, plus a plain JSON conversation export stored privately. Exercise a restore in isolation. Before a Pi upgrade, reopen a restored copy of real data with simulated tools and compare history and recovery behavior. If compatibility fails, keep the previous lockfile and restore its matching backup. Introduce a separate host SQLite file with migrations when host-owned records are needed.

## Acceptance checks

- On Mint, authenticate, send a synthetic prompt, and see incremental output through the configured gateway. Confirm the gateway ID and payload privacy settings. Verify unauthorized reads and cross-origin mutations fail.
- Disconnect SSE mid-turn and reconnect. The same thread should show the committed transcript and current progress without duplicating a message. Retrying with the original request ID should still admit a single turn.
- Kill the process during a response and allow systemd to restart it. Reload the same thread and verify what Pi persisted, how the interrupted attempt is shown, and the resumed turn's terminal state. Repeat with the offline provider for a deterministic regression check.
- Restore an encrypted backup into a fresh state directory offline, open it with simulated inference, and compare conversation identity and messages. Check that the JSON export remains readable independently of Pi.

Later phases cover the Google and GitHub briefing, scheduling, T3 coding jobs, and approved writes.
