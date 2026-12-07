/**
 * Runtime assembly: model registry + streamFn shared by every agent run.
 */
import type { Config } from "./config.js";
import { ModelRegistry } from "./providers.js";
import type { AgentRuntime } from "./agents.js";

export function buildRuntime(config: Config): AgentRuntime {
  const registry = new ModelRegistry(config);
  return {
    model: registry.main,
    resolve: (ref) => registry.resolve(ref),
    streamFn: registry.models.streamSimple.bind(registry.models),
  };
}
