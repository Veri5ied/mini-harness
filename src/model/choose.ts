import { FallbackModel } from "./fallback";
import { ClaudeModel, DEFAULT_MODEL, type ModelPort } from "./model";
import { OPENROUTER_DEFAULT_MODEL, OpenRouterModel } from "./openrouter";

type Env = Record<string, string | undefined>;

/**
 * Where model calls go.
 *
 * - MODELS="anthropic:claude-opus-5-6,openrouter:z-ai/glm-5.3:free" lists models in order of
 *   preference: when one can't be reached, the call goes to the next (decision 0017).
 * - Or PROVIDER ("anthropic", the default, or "openrouter") and MODEL, for one model.
 */
export function modelFromEnv(env: Env = process.env, options: { compactAt?: number } = {}): ModelPort {
  if (env.MODELS) {
    const chain = env.MODELS.split(",").map((entry) => entry.trim()).filter(Boolean).map((entry) => {
      const at = entry.indexOf(":");
      if (at < 0) throw new Error(`MODELS entries look like provider:model, not "${entry}"`);
      return one(entry.slice(0, at), entry.slice(at + 1), env, options);
    });
    return chain.length === 1 ? chain[0]! : new FallbackModel(chain);
  }
  return one(env.PROVIDER ?? "anthropic", env.MODEL, env, options);
}

function one(provider: string, model: string | undefined, env: Env, options: { compactAt?: number }): ModelPort {
  if (provider === "openrouter") return new OpenRouterModel({ model: model || OPENROUTER_DEFAULT_MODEL, apiKey: env.OPENROUTER_API_KEY, ...options });
  if (provider === "anthropic") return new ClaudeModel({ model: model || DEFAULT_MODEL, ...options });
  throw new Error(`the provider must be "anthropic" or "openrouter", not "${provider}"`);
}
