import type { FastifyInstance, FastifyReply } from "fastify";
import { morningBriefingId, scheduleTimePattern, type Schedule } from "../shared/contracts/routine.ts";
import type { Briefings } from "./briefings.ts";
import { RoutineConflict } from "./morning-routine.ts";
import type { PiSession } from "./pi-session.ts";

const path = `/api/routines/${morningBriefingId}`;
const scheduleSchema = {
  type: "object", additionalProperties: false, required: ["weekdays", "localTime"],
  properties: {
    weekdays: { type: "array", minItems: 1, maxItems: 7, uniqueItems: true,
      items: { type: "integer", minimum: 1, maximum: 7 } },
    localTime: { type: "string", pattern: scheduleTimePattern },
  },
};

function ordered(schedule: Schedule): Schedule {
  return { localTime: schedule.localTime, weekdays: [...schedule.weekdays].sort((a, b) => a - b) };
}

function conflict(error: unknown, reply: FastifyReply) {
  if (!(error instanceof RoutineConflict)) throw error;
  return reply.code(409).send({ error: error.message });
}

export function registerRoutineRoutes(app: FastifyInstance, briefings: Briefings, session: PiSession) {
  const { routine } = briefings;
  app.get(path, () => routine.get());
  app.post<{ Body: Schedule }>(`${path}/preview`, {
    bodyLimit: 1024, schema: { body: scheduleSchema },
  }, ({ body }) => routine.preview(ordered(body)));

  app.post<{ Body: { schedule: Schedule; version: string; enable: boolean } }>(path, {
    bodyLimit: 1024,
    schema: { body: {
      type: "object", additionalProperties: false, required: ["schedule", "version", "enable"],
      properties: {
        schedule: scheduleSchema, version: { type: "string", pattern: "^[a-f0-9]{64}$" }, enable: { type: "boolean" },
      },
    } },
  }, async ({ body }, reply) => {
    try {
      await routine.save(ordered(body.schedule), body.version, body.enable, () => session.briefingThread());
      briefings.checkSchedule();
      return routine.get();
    } catch (error) {
      return conflict(error, reply);
    }
  });

  app.post<{ Body: { revision: number } }>(`${path}/pause`, {
    bodyLimit: 1024,
    schema: { body: {
      type: "object", additionalProperties: false, required: ["revision"],
      properties: { revision: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER } },
    } },
  }, ({ body }, reply) => {
    try {
      routine.pause(body.revision);
      briefings.checkSchedule();
      return routine.get();
    } catch (error) {
      return conflict(error, reply);
    }
  });
}
