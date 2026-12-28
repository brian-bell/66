import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, defineExtension, defineTask, type Conversation, type Harness, type TaskId } from "@earendil-works/pi-durable";
import { sameRoutineWake, type RoutineWake } from "./routine-dispatch.ts";

function wakeRecord(kind: string) {
  return defineDoc<{ taskId: number | null; wake: RoutineWake | null }>({
    kind,
    scope: "session",
    version: 1,
    initial: () => ({ taskId: null, wake: null }),
    checkpointWhen: () => true,
  });
}

export function createRoutineWakeExtension(onWake: (wake: RoutineWake) => void, kind: "routine" | "watch" = "routine") {
  const currentWake = wakeRecord(`66.${kind}-wake`);
  const task = defineTask<RoutineWake, { phase: "wait" } | { phase: "wake" }, null>({
    name: kind === "routine" ? "66.occurrence-wake" : "66.watch-occurrence-wake",
    version: 1,
    initial: () => ({ phase: "wait" }),
    phases: {
      wait: ({ input }, runtime, context) => runtime.sleepUntil(Date.parse(input.dueAt), { phase: "wake" }, context),
      wake: async ({ input }, runtime, context) => {
        onWake(input);
        await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context);
      },
    },
    abort: (_task, runtime, context) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
  });

  return {
    extension: defineExtension({ name: `66-${kind}-wake`, tasks: [task] }),
    async arm(harness: Harness, root: Conversation, wake: RoutineWake | null) {
      const replaced = await root.commit(async (tx) => {
        const current = await tx.doc(currentWake);
        const previous = current.taskId as TaskId | null;
        if (!previous && !wake) return null;
        if (previous && wake && sameRoutineWake(current.wake, wake)) {
          const existing = await tx.task(previous);
          if (existing && !existing.abortRequested && existing.state.status !== "terminal" && existing.state.status !== "completing") {
            return null;
          }
        }
        current.wake = wake;
        current.taskId = wake ? await tx.createTask(task, wake, {
          ownership: { kind: "conversation" }, background: true,
        }) : null;
        return previous;
      }, BACKGROUND_CONTEXT);
      if (replaced) await harness.abortTask(replaced, BACKGROUND_CONTEXT);
    },
  };
}
