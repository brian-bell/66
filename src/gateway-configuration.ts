import type { GatewaySettings } from "./gateway.ts";

export function gatewayConfiguration(env: NodeJS.ProcessEnv): GatewaySettings {
  function required(name: string, pattern: RegExp) {
    const value = env[name];
    if (!value || !pattern.test(value)) throw new Error(`Missing or invalid ${name}. See .env.example.`);
    return value;
  }

  function capability(name: string) {
    const value = env[name];
    if (!value) return undefined;
    if (value !== "true" && value !== "false") throw new Error(`${name} must be true or false`);
    return value === "true";
  }

  const modelId = required("GATEWAY_MODEL", /^(?:@cf\/)?[a-z\d._-]+\/[a-z\d._:-]+$/i);
  const api = env.GATEWAY_API || undefined;
  if (api !== undefined && api !== "responses" && api !== "completions") throw new Error("Invalid GATEWAY_API");
  const contextWindow = Number(env.GATEWAY_CONTEXT_WINDOW || (["openai/gpt-6.1-terra", "openai/gpt-6.3-astra"].includes(modelId) ? 128_000 : 16_384));
  if (!Number.isSafeInteger(contextWindow) || contextWindow < 16_384) {
    throw new Error("GATEWAY_CONTEXT_WINDOW must be an integer of at least 16384");
  }
  const outputTokens = env.GATEWAY_OUTPUT_TOKENS ? Number(env.GATEWAY_OUTPUT_TOKENS) : undefined;
  if (outputTokens !== undefined && (!Number.isSafeInteger(outputTokens) || outputTokens < 1024 || outputTokens > contextWindow)) {
    throw new Error("GATEWAY_OUTPUT_TOKENS must be an integer between 1024 and GATEWAY_CONTEXT_WINDOW");
  }
  return {
    accountId: required("CLOUDFLARE_ACCOUNT_ID", /^[a-f\d]{32}$/i),
    gatewayId: required("CLOUDFLARE_GATEWAY_ID", /^[a-z\d_-]+$/i),
    token: required("CLOUDFLARE_API_TOKEN", /^[\x21-\x7e]+$/),
    modelId, api, contextWindow, outputTokens,
    reasoning: capability("GATEWAY_REASONING"), images: capability("GATEWAY_IMAGES"),
  };
}
