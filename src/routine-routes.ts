import type { FastifyInstance, FastifyReply } from "fastify";
import { requestIdPattern } from "../shared/contracts/chat.ts";
import { briefingSourceIds, morningBriefingId, routineNameLimit, scheduleTimePattern, type CreateRoutine, type Schedule } from "../shared/contracts/routine.ts";
import { validCalendarPreferences, type Briefings } from "./briefings.ts";
import { RoutineConflict } from "./morning-routine.ts";
import type { PiSession } from "./pi-session.ts";

const collection = "/api/routines";
const path = `${collection}/:routineId`;
const scheduleSchema = {
  type: "object", additionalProperties: false, required: ["weekdays", "localTime"],
  properties: {
    weekdays: { type: "array", minItems: 1, maxItems: 7, uniqueItems: true,
      items: { type: "integer", minimum: 1, maximum: 7 } },
    localTime: { type: "string", pattern: scheduleTimePattern },
  },
};

type Params = { routineId: string };

function ordered(schedule: Schedule): Schedule {
  return { localTime: schedule.localTime, weekdays: [...schedule.weekdays].sort((a, b) => a - b) };
}

function conflict(error: unknown, reply: FastifyReply) {
  if (!(error instanceof RoutineConflict)) throw error;
  return reply.code(409).send({ error: error.message });
}

export function registerRoutineRoutes(app: FastifyInstance, briefings: Briefings, session: PiSession) {
  const { routines } = briefings;
  app.get(collection, () => routines.list());
  app.post<{ Body: CreateRoutine }>(collection, {
    bodyLimit: 2048,
    schema: { body: {
      type: "object", additionalProperties: false, required: ["requestId", "name", "schedule", "timeZone", "sourceIds"],
      properties: {
        requestId: { type: "string", pattern: requestIdPattern },
        name: { type: "string", minLength: 1, maxLength: routineNameLimit },
        schedule: scheduleSchema,
        timeZone: { type: "string", maxLength: 100 },
        sourceIds: { type: "array", minItems: 1, uniqueItems: true, items: { enum: briefingSourceIds } },
      },
    } },
  }, ({ body }, reply) => {
    const name = body.name.trim();
    const timeZone = body.timeZone.trim();
    if (!name || !validCalendarPreferences({ calendarIds: ["primary"], timeZone })) {
      return reply.code(400).send({ error: "Enter a routine name and a valid IANA time zone." });
    }
    return reply.code(201).send(routines.create({ ...body, name, timeZone, schedule: ordered(body.schedule) }));
  });
  app.get<{ Params: Params }>(path, ({ params }, reply) => routines.forId(params.routineId)?.get() ?? reply.callNotFound());
  app.post<{ Params: Params; Body: Schedule }>(`${path}/preview`, {
    bodyLimit: 1024, schema: { body: scheduleSchema },
  }, ({ params, body }, reply) => routines.forId(params.routineId)?.preview(ordered(body)) ?? reply.callNotFound());

  app.post<{ Params: Params; Body: { schedule: Schedule; version: string; enable: boolean } }>(path, {
    bodyLimit: 1024,
    schema: { body: {
      type: "object", additionalProperties: false, required: ["schedule", "version", "enable"],
      properties: {
        schedule: scheduleSchema, version: { type: "string", pattern: "^[a-f0-9]{64}$" }, enable: { type: "boolean" },
      },
    } },
  }, async ({ params, body }, reply) => {
    const routine = routines.forId(params.routineId);
    if (!routine) return reply.callNotFound();
    try {
      const saved = routine.configuration();
      await routine.save(ordered(body.schedule), body.version, body.enable, async () =>
        saved.conversationId ?? (saved.id === morningBriefingId ? session.briefingThread() : session.routineThread(saved)));
      briefings.checkSchedule();
      return routine.get();
    } catch (error) {
      return conflict(error, reply);
    }
  });

  app.post<{ Params: Params; Body: { revision: number } }>(`${path}/pause`, {
    bodyLimit: 1024,
    schema: { body: {
      type: "object", additionalProperties: false, required: ["revision"],
      properties: { revision: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER } },
    } },
  }, ({ params, body }, reply) => {
    const routine = routines.forId(params.routineId);
    if (!routine) return reply.callNotFound();
    try {
      routine.pause(body.revision);
      briefings.checkSchedule();
      return routine.get();
    } catch (error) {
      return conflict(error, reply);
    }
  });
}
