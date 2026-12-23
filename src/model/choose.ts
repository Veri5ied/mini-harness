import { ClaudeModel, DEFAULT_MODEL, type ModelPort } from "./model";
import { OPENROUTER_DEFAULT_MODEL, OpenRouterModel } from "./openrouter";

/**
 * PROVIDER picks where model calls go: "anthropic" (the default) or "openrouter".
 * MODEL names the model, in that provider's own naming.
 */
export function modelFromEnv(env = process.env, options: { compactAt?: number } = {}): ModelPort {
  const provider = env.PROVIDER ?? "anthropic";
  if (provider === "openrouter") return new OpenRouterModel({ model: env.MODEL ?? OPENROUTER_DEFAULT_MODEL, apiKey: env.OPENROUTER_API_KEY });
  if (provider === "anthropic") return new ClaudeModel({ model: env.MODEL ?? DEFAULT_MODEL, ...options });
  throw new Error(`PROVIDER must be "anthropic" or "openrouter", not "${provider}"`);
}
