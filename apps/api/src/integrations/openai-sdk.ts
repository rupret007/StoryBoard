import { managerLlmModel, openAiCompatibleClientOptions, scopedLlmModel } from "@storyboard/shared";

type ConfigReader = { get(key: string): unknown };

function readString(config: ConfigReader, key: string): string | undefined {
  const value = config.get(key);
  return typeof value === "string" ? value : undefined;
}

function llmEnv(config: ConfigReader) {
  return {
    LLM_BASE_URL: readString(config, "LLM_BASE_URL"),
    LLM_API_KEY: readString(config, "LLM_API_KEY"),
    LLM_MODEL: readString(config, "LLM_MODEL"),
    OPENAI_API_KEY: readString(config, "OPENAI_API_KEY"),
    OPENAI_MANAGER_MODEL: readString(config, "OPENAI_MANAGER_MODEL"),
    OPENAI_MODEL: readString(config, "OPENAI_MODEL")
  };
}

/** SDK client options. A custom base URL never receives OPENAI_API_KEY; a missing LLM_API_KEY stays unconfigured. */
export function openAiSdkOptions(config: ConfigReader, extra?: { timeout?: number; maxRetries?: number }) {
  const resolved = openAiCompatibleClientOptions(llmEnv(config));
  if (!resolved.apiKey) throw new Error("An OpenAI-compatible API key is not configured");
  return {
    apiKey: resolved.apiKey,
    ...(resolved.baseURL ? { baseURL: resolved.baseURL } : {}),
    ...extra
  };
}

export function configuredManagerModel(config: ConfigReader): string {
  return managerLlmModel(llmEnv(config));
}

export function configuredScopedModel(config: ConfigReader, configured: string | undefined, fallback: string): string {
  return scopedLlmModel(llmEnv(config), configured, fallback);
}
