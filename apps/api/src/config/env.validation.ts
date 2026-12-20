import { isSafeSentryRelease, sentryReleaseName } from "@storyboard/shared";
import { z } from "zod";
import { parseSecretKeyring } from "../integrations/crypto/secret-box";

const dailyAiLimit = z.number().int().min(0).max(2_147_483_647);

function ipv4Parts(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const bytes = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN));
  if (bytes.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return [bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!];
}

function ipv4Blocked(parts: [number, number, number, number]): boolean {
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function ipv6Groups(host: string): number[] | null {
  let value = host.toLowerCase();
  if (value.startsWith("[") && value.endsWith("]")) value = value.slice(1, -1);
  const zone = value.indexOf("%");
  if (zone !== -1) value = value.slice(0, zone);
  if (!value.includes(":")) return null;
  let v4Tail: [number, number] | null = null;
  if (value.includes(".")) {
    const lastColon = value.lastIndexOf(":");
    const tail = ipv4Parts(value.slice(lastColon + 1));
    if (!tail) return null;
    v4Tail = [(tail[0] << 8) | tail[1], (tail[2] << 8) | tail[3]];
    value = value.slice(0, lastColon);
  }
  const halves = value.split("::");
  if (halves.length > 2) return null;
  const parseSide = (side: string) => {
    if (!side) return [] as number[];
    const groups = side.split(":");
    if (groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
    return groups.map((group) => Number.parseInt(group, 16));
  };
  const target = v4Tail ? 6 : 8;
  if (halves.length === 1) {
    const left = parseSide(halves[0] ?? "");
    if (!left || left.length !== target) return null;
    return v4Tail ? [...left, ...v4Tail] : left;
  }
  const left = parseSide(halves[0] ?? "");
  const right = parseSide(halves[1] ?? "");
  if (!left || !right) return null;
  const missing = target - left.length - right.length;
  if (missing < 0) return null;
  const groups = [...left, ...Array<number>(missing).fill(0), ...right];
  return v4Tail ? [...groups, ...v4Tail] : groups;
}

function ipv6Blocked(groups: number[]): boolean {
  if (groups.length !== 8) return false;
  const mapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
  if (mapped) {
    const high = groups[6] ?? 0;
    const low = groups[7] ?? 0;
    return ipv4Blocked([(high >> 8) & 255, high & 255, (low >> 8) & 255, low & 255]);
  }
  if (groups.every((group) => group === 0)) return true;
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return true;
  const first = groups[0] ?? 0;
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  return false;
}

function hasAsciiControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** https in production, and http only for localhost outside it. Blocks private and metadata hosts in production. */
function rejectUnsafeOutboundUrl(ctx: z.RefinementCtx, nodeEnv: string, raw: string, label: string) {
  let endpoint: URL;
  try {
    endpoint = new URL(raw);
  } catch {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `${label} must be a valid absolute URL`,
      path: [label]
    });
    return;
  }
  const localHttp = endpoint.protocol === "http:" && (endpoint.hostname === "localhost" || endpoint.hostname === "127.0.0.1");
  if (nodeEnv === "production") {
    if (endpoint.protocol !== "https:") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${label} must use https: in production`,
        path: [label]
      });
    }
    if (isBlockedLlmHostname(endpoint.hostname)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${label} must not target a private, loopback, link-local, or metadata host in production`,
        path: [label]
      });
    }
    return;
  }
  if (endpoint.protocol !== "https:" && !localHttp) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `${label} may use http: only for localhost or 127.0.0.1 outside production`,
      path: [label]
    });
  }
}

/** Production outbound endpoints must not be loopback, private, link-local, or cloud metadata. */
function isBlockedLlmHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.+$/, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host === "metadata.google.internal" || host.endsWith(".metadata.google.internal")) {
    return true;
  }
  const v4 = ipv4Parts(host);
  if (v4) return ipv4Blocked(v4);
  const v6 = ipv6Groups(host);
  return v6 ? ipv6Blocked(v6) : false;
}
const dailyLimit = z.union([
  dailyAiLimit,
  z.string().regex(/^(?:0|[1-9]\d*)$/).transform(Number).pipe(dailyAiLimit)
]);
export const socialCaptionDailyCallLimitSchema = dailyLimit.default(100);
export const managerDailyCallLimitSchema = dailyLimit.default(200);
export const managerDailyTokenLimitSchema = dailyLimit.default(1_000_000);
export const bandLimitsSchema = z.strictObject({
  managerCalls: dailyLimit.optional(),
  managerTokens: dailyLimit.optional(),
  captionCalls: dailyLimit.optional()
});
export const bandQuotaOverridesSchema = z.preprocess((value) => {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return null; }
}, z.record(z.string().min(1), bandLimitsSchema)).default({});

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    API_PORT: z.coerce.number().int().positive().default(4000),
    API_LISTEN_HOST: z.string().min(1).default("0.0.0.0"),
    WEB_URL: z.string().url().default("http://localhost:3000"),
    API_URL: z.string().url().default("http://localhost:4000"),
    DATABASE_URL: z.string().min(1, "DATABASE_URL is required (see .env.example)"),
    // Optional direct connection for Prisma CLI migrations (Neon). Blank means unset.
    // The API process keeps using DATABASE_URL and never opens this URL.
    DIRECT_DATABASE_URL: z.preprocess(
      (value) => {
        if (typeof value !== "string") return value;
        const trimmed = value.trim();
        return trimmed === "" ? undefined : trimmed;
      },
      z.string().min(1).optional()
    ),
    REDIS_URL: z.string().min(1, "REDIS_URL is required (see .env.example)"),
    SESSION_SECRET: z
      .string()
      .min(8, "SESSION_SECRET must be at least 8 characters"),
    COOKIE_DOMAIN: z.string().optional(),
    OPENAI_ENABLED: z
      .string()
      .optional()
      .transform((value) => value === "true"),
    OPENAI_API_KEY: z.string().optional(),
    OPENAI_MODEL: z.string().optional(),
    OPENAI_ADVISOR_CONTEXT: z.enum(["aggregate", "full"]).default("aggregate"),
    OPENAI_MANAGER_MODEL: z.string().optional(),
    LLM_BASE_URL: z.preprocess(
      (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
      z.string().url().optional()
    ),
    LLM_API_KEY: z.string().optional(),
    LLM_MODEL: z.string().optional(),
    BOOKING_SENDING_DOMAIN: z.string().trim().optional(),
    BOOKING_SENDING_DKIM_SELECTOR: z.string().trim().optional(),
    BOOKING_SENDING_IP: z.string().trim().optional(),
    BOOKING_UNSUBSCRIBE_MAILTO: z.string().trim().optional(),
    BOOKING_POSTAL_ADDRESS: z.string().trim().optional(),
    BOOKING_UNSUBSCRIBE_URL: z.string().trim().optional(),
    BOOKING_AGENT_REAL_SEND_ENABLED: z.string().optional().transform((value) => value === "true"),
    BOOKING_AGENT_SCHEDULER_ENABLED: z.string().optional().transform((value) => value === "true"),
    BOOKING_ADVISOR_AUTOMATION_ENABLED: z.string().optional().transform((value) => value === "true"),
    GMAIL_REPLY_SYNC_ENABLED: z.string().optional().transform((value) => value === "true"),
    BOOKING_GMAIL_REQUIRE_REAL: z.string().optional().transform((value) => value === "true"),
    GROKBOT_WEBHOOK_URL: z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), z.string().url().optional()),
    GROKBOT_WEBHOOK_SECRET: z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), z.string().min(32).optional()),
    // Optional. When set, outbound Grok Bot webhooks also send Authorization: Bearer. Never log the value.
    GROKBOT_WEBHOOK_BEARER_TOKEN: z.preprocess((value) => {
      if (typeof value !== "string") return value;
      const trimmed = value.trim();
      return trimmed === "" ? undefined : trimmed;
    }, z.string().min(16).refine((value) => !hasAsciiControl(value), "must not contain CR, LF, or other control characters").optional()),
    // Optional BandDuder system email (invites, notices). Separate from band Gmail.
    // All three blank: mock outbox outside production, safe no-op in production.
    SYSTEM_MAIL_HTTP_URL: z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), z.string().trim().url().optional()),
    SYSTEM_MAIL_HTTP_TOKEN: z.preprocess((value) => {
      if (typeof value !== "string") return value;
      const trimmed = value.trim();
      return trimmed === "" ? undefined : trimmed;
    }, z.string().min(16).refine((value) => !hasAsciiControl(value), "must not contain CR, LF, or other control characters").optional()),
    SYSTEM_MAIL_FROM: z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), z.string().trim().email().optional()),
    GMAIL_REPLY_SYNC_REPEAT_MS: z.coerce.number().int().positive().optional(),
    MANAGER_SCHEDULE_SCAN_MS: z.coerce.number().int().min(60000).optional(),
    // How often stored band credentials are checked with the provider (read-only). Default one day.
    INTEGRATION_TOKEN_HEALTH_MS: z.coerce.number().int().min(60000).optional(),
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    GOOGLE_OAUTH_REFRESH_TOKEN: z.string().optional(),
    GOOGLE_REDIRECT_URI: z.string().optional(),
    GOOGLE_CALENDAR_DEFAULT_ID: z.string().optional(),
    GOOGLE_DRIVE_ROOT_FOLDER_ID: z.string().optional(),
    INTEGRATION_SECRETS_ENCRYPTION_KEY: z.string().optional(),
    // Optional keyring: comma-separated `kid:base64key`; the first entry encrypts.
    // Never echo the value in an error.
    INTEGRATION_SECRETS_KEYS: z.preprocess(
      (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
      z.string().optional().superRefine((value, ctx) => {
        const parsed = parseSecretKeyring(value);
        if (!parsed.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: parsed.error });
      })
    ),
    ENABLE_QUEUE_WORKER: z.string().optional(),
    BANDSINTOWN_APP_ID: z.string().optional(),
    TICKETMASTER_API_KEY: z.string().optional(),
    GOOGLE_OPERATOR_REDIRECT_URI: z
      .string()
      .url()
      .default("http://localhost:4000/auth/operator/google/callback"),
    SIGNUP_MODE: z.enum(["invite_only", "allowlist", "open"]).default("invite_only"),
    // A blank value (e.g. `BOOTSTRAP_OWNER_EMAIL=` in .env) means "unset", not an invalid email.
    BOOTSTRAP_OWNER_EMAIL: z.preprocess(
      (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
      z.string().trim().email().optional()
    ),
    PLATFORM_ADMIN_EMAIL: z.preprocess(
      (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
      z.string().trim().email().optional()
    ),
    AUTH_DEV_BYPASS: z
      .string()
      .optional()
      .transform((value) => value === "true"),
    // Local development deliberately supports `dev@localhost`, which Zod's
    // internet-email validator rejects despite it being a valid local mailbox.
    SEED_OPERATOR_EMAIL: z.string().trim().min(3).max(320).refine(
      (value) => /^[^@\s]+@[^@\s]+$/.test(value),
      "SEED_OPERATOR_EMAIL must contain a local part and domain"
    ).optional(),
    INVITE_EXPIRY_DAYS: z.coerce.number().int().positive().max(90).default(14),
    WORKFLOW_STALE_FOLLOWUP_DAYS: z.coerce
      .number()
      .int()
      .positive()
      .max(90)
      .default(7),
    WORKFLOW_AUTOMATION_REPEAT_MS: z.coerce
      .number()
      .int()
      .positive()
      .optional(),
    SHOW_DAY_SCAN_MS: z.coerce.number().int().min(60000).optional(),
    STUCK_QUEUE_THRESHOLD_MS: z.coerce.number().int().min(60000).max(3600000).optional(),
    WORKFLOW_DIGEST_DAILY_MS: z.coerce
      .number()
      .int()
      .positive()
      .optional(),
    WORKFLOW_DIGEST_WEEKLY_MS: z.coerce
      .number()
      .int()
      .positive()
      .optional(),
    TELEGRAM_BOT_TOKEN: z.string().optional(),
    TELEGRAM_BOT_USERNAME: z
      .string()
      .optional()
      .transform((v) => (typeof v === "string" && v.trim() ? v.trim() : undefined)),
    TELEGRAM_REGISTRATION_TTL_MINUTES: z.coerce
      .number()
      .int()
      .min(5)
      .max(120)
      .optional(),
    TELEGRAM_WEBHOOK_SECRET: z
      .string()
      .optional()
      .transform((v) => (typeof v === "string" && v.trim() ? v.trim() : undefined)),
    STRIPE_SECRET_KEY: z
      .string()
      .optional()
      .transform((v) => (typeof v === "string" && v.trim() ? v.trim() : undefined)),
    STRIPE_WEBHOOK_SECRET: z
      .string()
      .optional()
      .transform((v) => (typeof v === "string" && v.trim() ? v.trim() : undefined)),
    SOCIAL_ADAPTER: z
      .string()
      .optional()
      .transform((value) => (value === "real" ? "real" : "mock")),
    SOCIAL_ENABLED_PLATFORMS: z.string().optional(),
    SOCIAL_MEDIA_TOKEN_TTL_SECONDS: z.coerce.number().int().min(3600).max(86400).optional(),
    METRICOOL_ENABLED: z.string().optional().transform((value) => value === "true"),
    METRICOOL_TOKEN: z.string().optional(),
    SOCIAL_MEDIA_DIR: z.string().optional(),
    BAND_ASSETS_DIR: z.string().optional(),
    MANAGER_DAILY_CALL_LIMIT: managerDailyCallLimitSchema,
    MANAGER_DAILY_TOKEN_LIMIT: managerDailyTokenLimitSchema,
    AI_QUOTA_OVERRIDES: bandQuotaOverridesSchema,
    SOCIAL_CAPTION_DAILY_CALL_LIMIT: socialCaptionDailyCallLimitSchema,
    META_APP_ID: z.string().optional(),
    META_APP_SECRET: z.string().optional(),
    YOUTUBE_CLIENT_ID: z.string().optional(),
    YOUTUBE_CLIENT_SECRET: z.string().optional(),
    YOUTUBE_PUBLISH_REDIRECT_URI: z.string().optional(),
    TIKTOK_CLIENT_KEY: z.string().optional(),
    TIKTOK_CLIENT_SECRET: z.string().optional(),
    // Optional server-side product analytics. Blank means off. Never log the key.
    POSTHOG_KEY: z.preprocess(
      (value) => (typeof value === "string" ? value.trim() || undefined : value),
      z.string().optional()
    ),
    POSTHOG_HOST: z.preprocess(
      (value) => (typeof value === "string" ? value.trim() || undefined : value),
      z.string().url().optional()
    ),
    // Optional non-secret Sentry release (git SHA or package@version). Blank does not block startup.
    SENTRY_RELEASE: z.preprocess(
      (value) => {
        if (typeof value !== "string") return value;
        if (value.trim() === "") return undefined;
        // Keep an unsafe raw value so the refine below rejects it, including a
        // leading invisible character that trim() would otherwise strip.
        return sentryReleaseName(value) ?? value;
      },
      z.string().max(200).refine(
        (value) => isSafeSentryRelease(value),
        "must be a release name up to 200 characters, without spaces, a URL, credentials, a path, or hidden characters"
      ).optional()
    )
  })
  .superRefine((data, ctx) => {
    if (data.SOCIAL_ADAPTER === "real" && !data.API_URL.startsWith("https://")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "API_URL must use https:// when SOCIAL_ADAPTER=real",
        path: ["API_URL"]
      });
    }
    if (data.AUTH_DEV_BYPASS && data.NODE_ENV === "production") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "AUTH_DEV_BYPASS cannot be enabled in production",
        path: ["AUTH_DEV_BYPASS"]
      });
    }
    if (data.NODE_ENV === "production") {
      const realAdapters = realAdapterSwitches(data);
      if (realAdapters.length && !integrationSecretsKeyConfigured(data)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `INTEGRATION_SECRETS_KEYS or INTEGRATION_SECRETS_ENCRYPTION_KEY is required in production when real adapters are on (${realAdapters.join(", ")})`,
          path: ["INTEGRATION_SECRETS_KEYS"]
        });
      }
      if (data.SESSION_SECRET.length < 32) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "SESSION_SECRET must be at least 32 characters in production",
          path: ["SESSION_SECRET"]
        });
      }
      if (
        /replace-me|change-me|changeme/i.test(data.SESSION_SECRET) ||
        /^(secret|password|session-secret)$/i.test(data.SESSION_SECRET)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "SESSION_SECRET cannot use a documented placeholder in production",
          path: ["SESSION_SECRET"]
        });
      }
      if (data.TELEGRAM_BOT_TOKEN?.trim() && !data.TELEGRAM_WEBHOOK_SECRET) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "TELEGRAM_WEBHOOK_SECRET is required in production when TELEGRAM_BOT_TOKEN is set",
          path: ["TELEGRAM_WEBHOOK_SECRET"]
        });
      }
      if (data.STRIPE_SECRET_KEY && !data.STRIPE_WEBHOOK_SECRET) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "STRIPE_WEBHOOK_SECRET is required in production when STRIPE_SECRET_KEY is set",
          path: ["STRIPE_WEBHOOK_SECRET"]
        });
      }
    }
    const systemMailParts = [data.SYSTEM_MAIL_HTTP_URL, data.SYSTEM_MAIL_HTTP_TOKEN, data.SYSTEM_MAIL_FROM].filter(Boolean).length;
    if (systemMailParts > 0 && systemMailParts < 3) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "SYSTEM_MAIL_HTTP_URL, SYSTEM_MAIL_HTTP_TOKEN, and SYSTEM_MAIL_FROM must be set together",
        path: ["SYSTEM_MAIL_HTTP_URL"]
      });
    }
    if (data.SYSTEM_MAIL_HTTP_URL) {
      rejectUnsafeOutboundUrl(ctx, data.NODE_ENV, data.SYSTEM_MAIL_HTTP_URL, "SYSTEM_MAIL_HTTP_URL");
    }
    if (data.LLM_BASE_URL) {
      const llmKey = data.LLM_API_KEY?.trim();
      if (!llmKey || llmKey === "replace-me") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "LLM_API_KEY is required when LLM_BASE_URL is set",
          path: ["LLM_API_KEY"]
        });
      }
      rejectUnsafeOutboundUrl(ctx, data.NODE_ENV, data.LLM_BASE_URL, "LLM_BASE_URL");
    }
    if (data.GROKBOT_WEBHOOK_URL) {
      rejectUnsafeOutboundUrl(ctx, data.NODE_ENV, data.GROKBOT_WEBHOOK_URL, "GROKBOT_WEBHOOK_URL");
      if (data.NODE_ENV === "production") {
        let endpoint: URL | null = null;
        try {
          endpoint = new URL(data.GROKBOT_WEBHOOK_URL);
        } catch {
          endpoint = null;
        }
        if (endpoint && (endpoint.username || endpoint.password)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "GROKBOT_WEBHOOK_URL must not include a username or password in production",
            path: ["GROKBOT_WEBHOOK_URL"]
          });
        }
      }
      if (data.NODE_ENV !== "production" && data.GROKBOT_WEBHOOK_BEARER_TOKEN) {
        let endpoint: URL | null = null;
        try {
          endpoint = new URL(data.GROKBOT_WEBHOOK_URL);
        } catch {
          endpoint = null;
        }
        if (endpoint && isBlockedLlmHostname(endpoint.hostname)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "GROKBOT_WEBHOOK_URL must not target a private, loopback, link-local, or metadata host when GROKBOT_WEBHOOK_BEARER_TOKEN is set",
            path: ["GROKBOT_WEBHOOK_URL"]
          });
        }
      }
    }
    if (!data.OPENAI_ENABLED) {
      return;
    }
    const key = [data.LLM_API_KEY, data.OPENAI_API_KEY]
      .map((value) => value?.trim())
      .find((value) => value && value !== "replace-me");
    if (!key) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "OPENAI_API_KEY or LLM_API_KEY must be set to a real key when OPENAI_ENABLED=true",
        path: ["OPENAI_API_KEY"]
      });
    }
  });

export type StoryboardEnv = z.infer<typeof envSchema>;

/** Settings that make BandDuder store or use a band's real provider tokens. */
export function realAdapterSwitches(env: {
  SOCIAL_ADAPTER?: string | undefined;
  BOOKING_AGENT_REAL_SEND_ENABLED?: boolean | undefined;
  BOOKING_GMAIL_REQUIRE_REAL?: boolean | undefined;
  GOOGLE_REDIRECT_URI?: string | undefined;
}): string[] {
  const on: string[] = [];
  if (env.SOCIAL_ADAPTER === "real") on.push("SOCIAL_ADAPTER=real");
  if (env.BOOKING_AGENT_REAL_SEND_ENABLED) on.push("BOOKING_AGENT_REAL_SEND_ENABLED=true");
  if (env.BOOKING_GMAIL_REQUIRE_REAL) on.push("BOOKING_GMAIL_REQUIRE_REAL=true");
  if (env.GOOGLE_REDIRECT_URI?.trim()) on.push("GOOGLE_REDIRECT_URI");
  return on;
}

function integrationSecretsKeyConfigured(env: {
  INTEGRATION_SECRETS_ENCRYPTION_KEY?: string | undefined;
  INTEGRATION_SECRETS_KEYS?: string | undefined;
}): boolean {
  const legacy = env.INTEGRATION_SECRETS_ENCRYPTION_KEY?.trim();
  if (legacy && legacy !== "replace-me") return true;
  const ring = parseSecretKeyring(env.INTEGRATION_SECRETS_KEYS);
  return ring.ok && ring.entries.length > 0;
}

export function validateEnv(config: Record<string, unknown>): StoryboardEnv {
  const parsed = envSchema.safeParse(config);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
      .join("; ");
    throw new Error(
      `BandDuder env validation failed. Copy .env.example to .env and adjust. ${detail}`
    );
  }
  return parsed.data;
}
