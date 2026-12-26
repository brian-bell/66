import { type Model } from "@earendil-works/pi-ai";
import { stream, streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";

export const requestTimeoutMs = 90_000;
const maxOutputTokens = 2_048;
const provider = "cloudflare-gateway";

export type GatewaySettings = {
  accountId: string;
  gatewayId: string;
  token: string;
  modelId: string;
  contextWindow: number;
};

export function createGateway(settings: GatewaySettings, fetchRequest = globalThis.fetch) {
  const models = createModels();
  const { accountId, gatewayId, token, modelId, contextWindow } = settings;
  const baseUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1`;
  const gatewayFetch: typeof fetch = (input, options) => {
    const deadline = AbortSignal.timeout(requestTimeoutMs);
    const signal = options?.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    return fetchRequest(input, { ...options, signal, redirect: "error" });
  };

  models.setProvider(createProvider({
    id: provider,
    baseUrl,
    auth: { apiKey: { name: "Cloudflare API token", resolve: async () => ({ auth: { apiKey: token } }) } },
    models: [{
      id: modelId,
      name: modelId,
      provider,
      api: "openai-completions",
      baseUrl,
      input: ["text"],
      reasoning: false,
      contextWindow,
      maxTokens: maxOutputTokens,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      compat: { supportsStore: false, supportsDeveloperRole: false },
      headers: {
        "cf-aig-gateway-id": gatewayId,
        "cf-aig-skip-cache": "true",
        "cf-aig-collect-log-payload": "false",
      },
    }],
    api: {
      stream: (model, context, options) =>
        stream(model as Model<"openai-completions">, context, { ...options, fetch: gatewayFetch, maxTokens: Math.min(options?.maxTokens ?? maxOutputTokens, maxOutputTokens) }),
      streamSimple: (model, context, options) =>
        streamSimple(model as Model<"openai-completions">, context, { ...options, fetch: gatewayFetch, maxTokens: Math.min(options?.maxTokens ?? maxOutputTokens, maxOutputTokens) }),
    },
  }));

  return { models, model: { provider, modelId } };
}
