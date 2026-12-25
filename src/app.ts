import Fastify, { LogController } from "fastify";

export const host = "127.0.0.1";

export function buildApp(port: number, logger = false) {
  const app = Fastify({
    logger,
    logController: new LogController({ disableRequestLogging: true }),
  });
  const authority = `${host}:${port}`;

  app.addHook("onRequest", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (request.headers.host !== authority && !(port === 80 && request.headers.host === host)) {
      return reply.code(400).send({ error: "Unexpected Host header" });
    }
  });

  app.get("/healthz", async () => ({ status: "ok" }));

  return app;
}
