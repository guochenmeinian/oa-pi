/**
 * Runtime assembly: model + streamFn shared by every agent run.
 */
import type { Config } from "./config.js";
import { buildModels, getMainModel } from "./providers.js";
import type { AgentRuntime } from "./agents.js";

export function buildRuntime(config: Config): AgentRuntime {
  const models = buildModels(config);
  return { model: getMainModel(models, config), streamFn: models.streamSimple.bind(models) };
}
