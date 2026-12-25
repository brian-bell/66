import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type Models } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, type ModelRef } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

// The caller owns exclusive write access to the database for the session's lifetime.
export async function openPiSession(path: string, models: Models, model: ModelRef) {
  const context = BACKGROUND_CONTEXT;
  const storage = await openNodeSqliteStorage(path);
  const harness = await Harness.open(storage, { models, registry: createRegistry() }, context);

  try {
    const conversation = await harness.root(context, { agent: { model } });
    return {
      conversationId: conversation.id,
      resume: () => harness.resume(),
      submit(content: string, requestId: string, requestContext = context) {
        return conversation.submit({ type: "input", content, requestId }, requestContext);
      },
      watch(requestContext = context) {
        return conversation.watch(requestContext);
      },
      close: () => harness.close(context),
    };
  } catch (error) {
    await harness.close(context).catch(() => {});
    throw error;
  }
}
