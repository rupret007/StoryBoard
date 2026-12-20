import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const envImport = await import(pathToFileURL(join(dir, "..", "dist", "config", "env.validation.js")).href);
const envMod = envImport.default ?? envImport;

function base(overrides = {}) {
  return {
    DATABASE_URL: "postgresql://storyboard:storyboard@localhost:5432/storyboard?schema=public",
    REDIS_URL: "redis://localhost:6379",
    SESSION_SECRET: "local-session-secret",
    ...overrides
  };
}

test("environment validation accepts the documented local development seed email", () => {
  const config = envMod.validateEnv(base({ SEED_OPERATOR_EMAIL: "dev@localhost" }));
  assert.equal(config.SEED_OPERATOR_EMAIL, "dev@localhost");
});

test("environment validation rejects malformed seed emails", () => {
  assert.throws(() => envMod.validateEnv(base({ SEED_OPERATOR_EMAIL: "not-an-email" })), /SEED_OPERATOR_EMAIL/);
});

test("Gmail reply synchronization remains disabled unless explicitly enabled", () => {
  assert.equal(envMod.validateEnv(base()).GMAIL_REPLY_SYNC_ENABLED, false);
  assert.equal(envMod.validateEnv(base({ GMAIL_REPLY_SYNC_ENABLED: "true" })).GMAIL_REPLY_SYNC_ENABLED, true);
});

test("product analytics settings are optional and blank means off", () => {
  assert.equal(envMod.validateEnv(base()).POSTHOG_KEY, undefined);
  const blank = envMod.validateEnv(base({ POSTHOG_KEY: "  ", POSTHOG_HOST: "" }));
  assert.equal(blank.POSTHOG_KEY, undefined);
  assert.equal(blank.POSTHOG_HOST, undefined);
  const set = envMod.validateEnv(base({ POSTHOG_KEY: " phc_placeholder ", POSTHOG_HOST: " https://eu.i.posthog.com " }));
  assert.equal(set.POSTHOG_KEY, "phc_placeholder");
  assert.equal(set.POSTHOG_HOST, "https://eu.i.posthog.com");
  assert.throws(() => envMod.validateEnv(base({ POSTHOG_HOST: "not-a-url" })), /POSTHOG_HOST/);
});

test("development still accepts the documented local session placeholder", () => {
  const config = envMod.validateEnv(base({
    NODE_ENV: "development",
    SESSION_SECRET: "replace-me"
  }));
  assert.equal(config.SESSION_SECRET, "replace-me");
});

test("production rejects weak or placeholder session secrets", () => {
  assert.throws(
    () => envMod.validateEnv(base({ NODE_ENV: "production", SESSION_SECRET: "replace-me" })),
    /SESSION_SECRET/
  );
  assert.throws(
    () => envMod.validateEnv(base({ NODE_ENV: "production", SESSION_SECRET: "shortsecret" })),
    /SESSION_SECRET/
  );
  assert.throws(
    () => envMod.validateEnv(base({
      NODE_ENV: "production",
      SESSION_SECRET: "local-demo-session-secret-change-me"
    })),
    /SESSION_SECRET/
  );
});

test("production accepts a high-entropy session secret", () => {
  const secret = "production-session-secret-32chars!!";
  const config = envMod.validateEnv(base({
    NODE_ENV: "production",
    SESSION_SECRET: secret
  }));
  assert.equal(config.SESSION_SECRET, secret);
});

test("production cannot enable AUTH_DEV_BYPASS", () => {
  assert.throws(
    () => envMod.validateEnv(base({
      NODE_ENV: "production",
      SESSION_SECRET: "production-session-secret-32chars!!",
      AUTH_DEV_BYPASS: "true"
    })),
    /AUTH_DEV_BYPASS/
  );
});

test("production requires a Telegram webhook secret when the bot token is set", () => {
  assert.throws(
    () => envMod.validateEnv(base({
      NODE_ENV: "production",
      SESSION_SECRET: "production-session-secret-32chars!!",
      TELEGRAM_BOT_TOKEN: "123:token"
    })),
    /TELEGRAM_WEBHOOK_SECRET/
  );
  const config = envMod.validateEnv(base({
    NODE_ENV: "production",
    SESSION_SECRET: "production-session-secret-32chars!!",
    TELEGRAM_BOT_TOKEN: "123:token",
    TELEGRAM_WEBHOOK_SECRET: "webhook-secret"
  }));
  assert.equal(config.TELEGRAM_WEBHOOK_SECRET, "webhook-secret");
});

test("development can keep Telegram inbound optional without a webhook secret", () => {
  const config = envMod.validateEnv(base({
    NODE_ENV: "development",
    TELEGRAM_BOT_TOKEN: "123:token"
  }));
  assert.equal(config.TELEGRAM_WEBHOOK_SECRET, undefined);
});

test("partial Stripe configuration allows production to start with checkout disabled", () => {
  const partial = envMod.validateEnv(base({
    NODE_ENV: "production",
    SESSION_SECRET: "production-session-secret-32chars!!",
    STRIPE_SECRET_KEY: "sk_test_123"
  }));
  assert.equal(partial.STRIPE_WEBHOOK_SECRET, undefined);
  const config = envMod.validateEnv(base({
    NODE_ENV: "production",
    SESSION_SECRET: "production-session-secret-32chars!!",
    STRIPE_SECRET_KEY: "sk_test_123",
    STRIPE_WEBHOOK_SECRET: "whsec_test"
  }));
  assert.equal(config.STRIPE_WEBHOOK_SECRET, "whsec_test");
});

test("Grok Bot bearer token is optional, trimmed, and at least 16 characters", () => {
  assert.equal(envMod.validateEnv(base()).GROKBOT_WEBHOOK_BEARER_TOKEN, undefined);
  assert.equal(envMod.validateEnv(base({ GROKBOT_WEBHOOK_BEARER_TOKEN: "   " })).GROKBOT_WEBHOOK_BEARER_TOKEN, undefined);
  const token = "a".repeat(16);
  assert.equal(envMod.validateEnv(base({ GROKBOT_WEBHOOK_BEARER_TOKEN: `  ${token}  ` })).GROKBOT_WEBHOOK_BEARER_TOKEN, token);
  assert.throws(() => envMod.validateEnv(base({ GROKBOT_WEBHOOK_BEARER_TOKEN: "a".repeat(15) })), /GROKBOT_WEBHOOK_BEARER_TOKEN/);
  assert.throws(() => envMod.validateEnv(base({ GROKBOT_WEBHOOK_BEARER_TOKEN: `${token.slice(0, 4)}\r\n${token.slice(4)}` })), /control characters/);
  assert.throws(() => envMod.validateEnv(base({ GROKBOT_WEBHOOK_BEARER_TOKEN: `${token.slice(0, 8)}\n${token.slice(8)}` })), /control characters/);
  assert.throws(() => envMod.validateEnv(base({ GROKBOT_WEBHOOK_BEARER_TOKEN: `${token}\u0000` })), /control characters/);
  assert.throws(() => envMod.validateEnv(base({ GROKBOT_WEBHOOK_BEARER_TOKEN: `${token}\u007f` })), /control characters/);
  assert.throws(() => envMod.validateEnv(base({ GROKBOT_WEBHOOK_BEARER_TOKEN: `${token.slice(0, 8)}\t${token.slice(8)}` })), /control characters/);
});

test("production Grok Bot webhook URL must be https and must not target private or metadata hosts", () => {
  const secret = "production-session-secret-32chars!!";
  const token = "b".repeat(16);
  const prod = (GROKBOT_WEBHOOK_URL, extra = {}) => base({
    NODE_ENV: "production",
    SESSION_SECRET: secret,
    GROKBOT_WEBHOOK_URL,
    ...extra
  });
  assert.throws(() => envMod.validateEnv(prod("http://bot.example.test/hooks")), /https:/);
  assert.throws(() => envMod.validateEnv(prod("http://169.254.169.254/latest/meta-data")), /private, loopback, link-local, or metadata/);
  assert.throws(() => envMod.validateEnv(prod("https://169.254.169.254/latest/meta-data", { GROKBOT_WEBHOOK_BEARER_TOKEN: token })), /private, loopback, link-local, or metadata/);
  assert.throws(() => envMod.validateEnv(prod("https://127.0.0.1/hooks")), /private, loopback, link-local, or metadata/);
  assert.throws(() => envMod.validateEnv(prod("https://localhost/hooks")), /private, loopback, link-local, or metadata/);
  assert.equal(
    envMod.validateEnv(prod("https://bot.example.test/hooks/storyboard", { GROKBOT_WEBHOOK_BEARER_TOKEN: token })).GROKBOT_WEBHOOK_URL,
    "https://bot.example.test/hooks/storyboard"
  );
  assert.throws(
    () => envMod.validateEnv(base({ GROKBOT_WEBHOOK_URL: "http://bot.example.test/hooks" })),
    /http:/
  );
  assert.equal(
    envMod.validateEnv(base({ GROKBOT_WEBHOOK_URL: "http://127.0.0.1:8080/hooks" })).GROKBOT_WEBHOOK_URL,
    "http://127.0.0.1:8080/hooks"
  );
  assert.throws(
    () => envMod.validateEnv(base({
      GROKBOT_WEBHOOK_URL: "https://169.254.169.254/latest/meta-data",
      GROKBOT_WEBHOOK_BEARER_TOKEN: token
    })),
    /when GROKBOT_WEBHOOK_BEARER_TOKEN is set/
  );
  assert.equal(
    envMod.validateEnv(base({ GROKBOT_WEBHOOK_URL: "https://169.254.169.254/latest/meta-data" })).GROKBOT_WEBHOOK_URL,
    "https://169.254.169.254/latest/meta-data"
  );
  assert.throws(() => envMod.validateEnv(prod("https://user:secret@bot.example.test/hooks")), /username or password/);
  assert.throws(() => envMod.validateEnv(prod("https://user@bot.example.test/hooks")), /username or password/);
  assert.throws(() => envMod.validateEnv(prod("https://:secret@bot.example.test/hooks")), /username or password/);
  assert.equal(
    envMod.validateEnv(base({ GROKBOT_WEBHOOK_URL: "https://user:secret@bot.example.test/hooks" })).GROKBOT_WEBHOOK_URL,
    "https://user:secret@bot.example.test/hooks"
  );
  assert.equal(
    envMod.validateEnv(base({ GROKBOT_WEBHOOK_URL: "http://user:secret@127.0.0.1:8080/hooks" })).GROKBOT_WEBHOOK_URL,
    "http://user:secret@127.0.0.1:8080/hooks"
  );
});

test("SENTRY_RELEASE is optional, trimmed, and rejected when it is a URL or too long", () => {
  assert.equal(envMod.validateEnv(base()).SENTRY_RELEASE, undefined);
  assert.equal(envMod.validateEnv(base({ SENTRY_RELEASE: "   " })).SENTRY_RELEASE, undefined);
  assert.equal(envMod.validateEnv(base({ SENTRY_RELEASE: "  storyboard@abc123  " })).SENTRY_RELEASE, "storyboard@abc123");
  assert.throws(() => envMod.validateEnv(base({ SENTRY_RELEASE: "https://publickey@o11.ingest.sentry.io/22" })), /SENTRY_RELEASE/);
  assert.throws(() => envMod.validateEnv(base({ SENTRY_RELEASE: "release name" })), /SENTRY_RELEASE/);
  assert.throws(() => envMod.validateEnv(base({ SENTRY_RELEASE: `sha\n${"a".repeat(8)}` })), /SENTRY_RELEASE/);
  assert.throws(() => envMod.validateEnv(base({ SENTRY_RELEASE: "a".repeat(201) })), /SENTRY_RELEASE/);
  const secret = "production-session-secret-32chars!!";
  assert.equal(
    envMod.validateEnv(base({ NODE_ENV: "production", SESSION_SECRET: secret })).SENTRY_RELEASE,
    undefined
  );
});

test("SENTRY_RELEASE rejects credentials, hidden characters, and path traversal", () => {
  for (const value of [
    "user:pass@host",
    "user:pass@",
    "storyboard:secret@sha",
    "release/sha",
    "../sha",
    "sha/../name",
    "abc\u200bdef",
    "\u202eabc123",
    "\ufeffabc123",
    "sha\u200edef"
  ]) {
    assert.throws(() => envMod.validateEnv(base({ SENTRY_RELEASE: value })), /SENTRY_RELEASE/, value);
  }
  assert.equal(envMod.validateEnv(base({ SENTRY_RELEASE: "storyboard@1.2.3" })).SENTRY_RELEASE, "storyboard@1.2.3");
  assert.equal(envMod.validateEnv(base({ SENTRY_RELEASE: "abc123def" })).SENTRY_RELEASE, "abc123def");
});

test("DIRECT_DATABASE_URL is optional and blank means the pooled URL stays in charge", () => {
  assert.equal(envMod.validateEnv(base()).DIRECT_DATABASE_URL, undefined);
  assert.equal(envMod.validateEnv(base({ DIRECT_DATABASE_URL: "  " })).DIRECT_DATABASE_URL, undefined);
  assert.equal(
    envMod.validateEnv(base({ DIRECT_DATABASE_URL: " postgresql://direct.example/storyboard " })).DIRECT_DATABASE_URL,
    "postgresql://direct.example/storyboard"
  );
});

test("development can keep Stripe inbound optional at boot without a webhook secret", () => {
  const config = envMod.validateEnv(base({
    NODE_ENV: "development",
    STRIPE_SECRET_KEY: "sk_test_123"
  }));
  assert.equal(config.STRIPE_WEBHOOK_SECRET, undefined);
});

test("an OpenAI-compatible endpoint is optional and a blank base URL stays unset", () => {
  const plain = envMod.validateEnv(base());
  assert.equal(plain.LLM_BASE_URL, undefined);
  assert.equal(plain.LLM_API_KEY, undefined);
  assert.equal(plain.LLM_MODEL, undefined);
  assert.equal(envMod.validateEnv(base({ LLM_BASE_URL: "  " })).LLM_BASE_URL, undefined);
  assert.equal(
    envMod.validateEnv(base({ LLM_BASE_URL: "https://api.x.ai/v1", LLM_API_KEY: "xai-test", LLM_MODEL: "grok-4" })).LLM_BASE_URL,
    "https://api.x.ai/v1"
  );
  assert.throws(() => envMod.validateEnv(base({ LLM_BASE_URL: "not a url" })), /LLM_BASE_URL/);
});

test("a custom LLM base URL requires its own key and https outside local dev", () => {
  const secret = "production-session-secret-32chars!!";
  assert.throws(() => envMod.validateEnv(base({ LLM_BASE_URL: "https://api.x.ai/v1" })), /LLM_API_KEY/);
  assert.throws(() => envMod.validateEnv(base({ LLM_BASE_URL: "https://api.x.ai/v1", LLM_API_KEY: "  " })), /LLM_API_KEY/);
  assert.throws(() => envMod.validateEnv(base({ LLM_BASE_URL: "https://api.x.ai/v1", LLM_API_KEY: "replace-me" })), /LLM_API_KEY/);
  assert.throws(
    () => envMod.validateEnv(base({ LLM_BASE_URL: "http://example.com/v1", LLM_API_KEY: "xai-test" })),
    /LLM_BASE_URL/
  );
  assert.equal(
    envMod.validateEnv(base({ LLM_BASE_URL: "http://localhost:8080/v1", LLM_API_KEY: "xai-test" })).LLM_BASE_URL,
    "http://localhost:8080/v1"
  );
  assert.equal(
    envMod.validateEnv(base({ LLM_BASE_URL: "http://127.0.0.1:8080/v1", LLM_API_KEY: "xai-test" })).LLM_BASE_URL,
    "http://127.0.0.1:8080/v1"
  );
  assert.throws(
    () => envMod.validateEnv(base({
      NODE_ENV: "production",
      SESSION_SECRET: secret,
      LLM_BASE_URL: "http://localhost:8080/v1",
      LLM_API_KEY: "xai-test"
    })),
    /https:/
  );
  assert.equal(
    envMod.validateEnv(base({
      NODE_ENV: "production",
      SESSION_SECRET: secret,
      OPENAI_ENABLED: "false",
      LLM_BASE_URL: "https://api.x.ai/v1",
      LLM_API_KEY: "xai-test"
    })).LLM_API_KEY,
    "xai-test"
  );
});

test("production rejects private, loopback, link-local, and metadata LLM hosts", () => {
  const secret = "production-session-secret-32chars!!";
  const blocked = [
    "https://169.254.169.254/latest/meta-data",
    "https://10.1.2.3/v1",
    "https://172.16.5.5/v1",
    "https://172.31.255.255/v1",
    "https://192.168.1.20/v1",
    "https://127.0.0.1/v1",
    "https://127.1/v1",
    "https://0.0.0.0/v1",
    "https://localhost/v1",
    "https://localhost./v1",
    "https://[::1]/v1",
    "https://[fc00::1]/v1",
    "https://[fd12:3456::1]/v1",
    "https://[fe80::1]/v1",
    "https://[::ffff:169.254.169.254]/v1",
    "https://2130706433/v1",
    "https://metadata.google.internal/computeMetadata/v1/",
    "https://METADATA.GOOGLE.INTERNAL./"
  ];
  for (const LLM_BASE_URL of blocked) {
    assert.throws(
      () => envMod.validateEnv(base({
        NODE_ENV: "production",
        SESSION_SECRET: secret,
        LLM_BASE_URL,
        LLM_API_KEY: "xai-test"
      })),
      /private, loopback, link-local, or metadata/,
      LLM_BASE_URL
    );
  }
  for (const LLM_BASE_URL of ["https://api.x.ai/v1", "https://172.15.0.1/v1", "https://8.8.8.8/v1", "https://[2001:4860:4860::8888]/v1"]) {
    assert.equal(
      envMod.validateEnv(base({
        NODE_ENV: "production",
        SESSION_SECRET: secret,
        LLM_BASE_URL,
        LLM_API_KEY: "xai-test"
      })).LLM_BASE_URL,
      LLM_BASE_URL
    );
  }
  assert.equal(
    envMod.validateEnv(base({ LLM_BASE_URL: "http://localhost:8080/v1", LLM_API_KEY: "xai-test" })).LLM_BASE_URL,
    "http://localhost:8080/v1"
  );
  assert.equal(
    envMod.validateEnv(base({ LLM_BASE_URL: "http://127.0.0.1:8080/v1", LLM_API_KEY: "xai-test" })).LLM_BASE_URL,
    "http://127.0.0.1:8080/v1"
  );
});

test("OPENAI_ENABLED accepts either a real OpenAI key or an LLM_API_KEY", () => {
  assert.throws(
    () => envMod.validateEnv(base({ OPENAI_ENABLED: "true", OPENAI_API_KEY: "replace-me" })),
    /OPENAI_API_KEY or LLM_API_KEY/
  );
  const viaLlm = envMod.validateEnv(base({ OPENAI_ENABLED: "true", OPENAI_API_KEY: "replace-me", LLM_API_KEY: "xai-test-key" }));
  assert.equal(viaLlm.LLM_API_KEY, "xai-test-key");
  const viaOpenAi = envMod.validateEnv(base({ OPENAI_ENABLED: "true", OPENAI_API_KEY: "sk-existing" }));
  assert.equal(viaOpenAi.OPENAI_API_KEY, "sk-existing");
});
