import { createHash, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { Readable } from "node:stream";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ConversationBusy, type ConversationView, type LiveState } from "@earendil-works/pi-durable";
import Fastify, { LogController, type FastifyError, type FastifyInstance } from "fastify";
import { maxMessageLength, type Progress, type Transcript, type Turn, type TurnAccepted } from "../shared/contracts/chat.ts";
import { type PiSession } from "./pi-session.ts";
import { registerWeb } from "./web.ts";

export const host = "127.0.0.1";

type ChatOptions = { session: PiSession; ownerToken: string; developmentOrigin?: string };

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

function transcript(view: ConversationView): Transcript {
  const messages = view.entries.flatMap((entry) =>
    (entry.model ?? []).flatMap((message) => {
      if (entry.kind !== "pi.user" && entry.kind !== "pi.assistant") return [];
      if (message.role !== "user" && message.role !== "assistant") return [];
      const text = typeof message.content === "string"
        ? message.content
        : message.content.map((block) => block.type === "text" ? block.text : "").join("");
      return [{
        id: entry.id,
        role: message.role,
        text,
        incomplete: message.role === "assistant" && message.stopReason !== "stop",
      }];
    }),
  );
  return { messages, earlier: view.before !== undefined };
}

function progress(view: ConversationView): Progress {
  const live = view.docs["pi.live"] as LiveState | undefined;
  const partial = live?.generation?.message?.content
    .map((block) => block.type === "text" ? block.text : "").join("") ?? "";
  const failure = live?.runFailure?.reason;
  const status = live?.run ? "running"
    : failure === "interrupted" || failure === "restart_limit" ? "interrupted"
    : failure ? "failed" : "idle";
  return { status, partial: status === "running" ? partial : "" };
}

function registerChat(app: FastifyInstance, { session, ownerToken, developmentOrigin }: ChatOptions, origin: string) {
  const expected = digest(`owner:${ownerToken}`);
  const activeStreams = new Set<() => void>();
  app.addHook("preClose", async () => {
    for (const close of activeStreams) close();
  });
  app.addHook("onClose", () => session.close());

  app.addHook("onRequest", async (request, reply) => {
    const header = request.headers.origin;
    if ((header !== undefined || request.method === "POST") && header !== origin
      && (developmentOrigin === undefined || header !== developmentOrigin)) {
      return reply.code(403).send({ error: "Unexpected request origin" });
    }
    if ((request.method === "GET" || request.method === "HEAD") && request.url === "/healthz") return;

    const match = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(request.headers.authorization ?? "");
    if (!match || !timingSafeEqual(expected, digest(Buffer.from(match[1]!, "base64").toString("utf8")))) {
      return reply.header("WWW-Authenticate", 'Basic realm="66"').code(401).send({ error: "Sign in as owner" });
    }
  });

  app.head("/api/chat", async (_, reply) => reply.code(204).send());
  registerWeb(app);

  app.post<{ Body: Turn }>("/api/chat", {
    bodyLimit: 64 * 1024,
    schema: {
      body: {
        type: "object",
        additionalProperties: false,
        required: ["text", "requestId"],
        properties: {
          text: { type: "string", minLength: 1, maxLength: maxMessageLength, pattern: "\\S" },
          requestId: { type: "string", pattern: "^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$" },
        },
      },
    },
  }, async (request, reply) => {
    if (request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
      return reply.code(415).send({ error: "Send an application/json body" });
    }
    const { text, requestId } = request.body;
    try {
      const submission = await session.submit(text.trim(), requestId);
      const { entry } = await submission.status(BACKGROUND_CONTEXT);
      return reply.code(202).send({ submissionId: submission.id, entryId: entry } satisfies TurnAccepted);
    } catch (error) {
      if (error instanceof ConversationBusy) {
        return reply.code(409).send({ error: "The previous turn is still running." });
      }
      throw error;
    }
  });

  app.get("/api/chat/export", { exposeHeadRoute: false }, async (_, reply) =>
    reply.type("application/json")
      .header("Content-Disposition", 'attachment; filename="66-chat.json"')
      .send(Readable.from(session.exportJson())),
  );

  app.get("/api/chat/events", { exposeHeadRoute: false }, async (_, reply) => {
    const controller = new AbortController();
    const raw = reply.raw;
    const close = () => {
      controller.abort();
      raw.end();
    };
    activeStreams.add(close);
    raw.once("close", () => {
      controller.abort();
      activeStreams.delete(close);
    });

    const watch = await session.watch(controller.signal);
    if (controller.signal.aborted) return;
    reply.hijack();
    for (const [name, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) raw.setHeader(name, value);
    }
    raw.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    raw.writeHead(200);

    let lastEntries: ConversationView["entries"] | undefined;
    let lastProgress: string | undefined;
    async function send(view: ConversationView) {
      let frame = "";
      if (view.entries !== lastEntries) {
        frame += `event: transcript\ndata: ${JSON.stringify(transcript(view))}\n\n`;
        lastEntries = view.entries;
      }
      const next = JSON.stringify(progress(view));
      if (frame || next !== lastProgress) {
        frame += `event: progress\ndata: ${next}\n\n`;
        lastProgress = next;
      }
      if (frame && !raw.write(frame)) await once(raw, "drain", { signal: controller.signal });
    }

    const heartbeat = setInterval(() => {
      if (!raw.writableNeedDrain) raw.write(": heartbeat\n\n");
    }, 15_000);
    try {
      await send(watch.value);
      watch.start(async (call) => {
        if (call.kind === "value") await send(call.value);
      });
      await watch.closed;
    } finally {
      clearInterval(heartbeat);
      await watch.stop();
      if (!raw.destroyed) close();
    }
  });
}

export function buildApp(port: number, logger = false, chat?: ChatOptions) {
  const app = Fastify({
    logger,
    logController: new LogController({ disableRequestLogging: true }),
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });
  const authority = port === 80 ? host : `${host}:${port}`;

  app.addHook("onRequest", async (request, reply) => {
    reply
      .header("Cache-Control", "no-store")
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", "no-referrer")
      .header("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    if (request.headers.host !== authority && !(port === 80 && request.headers.host === `${host}:80`)) {
      return reply.code(400).send({ error: "Unexpected Host header" });
    }
  });

  app.setErrorHandler<FastifyError>((error, _, reply) => {
    if (error.statusCode && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: "Invalid request" });
    }
    app.log.error("HTTP request failed");
    return reply.code(500).send({ error: "Request failed" });
  });
  app.get("/healthz", async () => ({ status: "ok" }));
  if (chat) registerChat(app, chat, `http://${authority}`);

  return app;
}
