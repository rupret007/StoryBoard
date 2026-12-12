import { z } from "zod";

const socialCaptionCallLimit = z.number().int().min(0).max(2_147_483_647);
export const socialCaptionDailyCallLimitSchema = z.union([
  socialCaptionCallLimit,
  z.string().regex(/^(?:0|[1-9]\d*)$/).transform(Number).pipe(socialCaptionCallLimit)
]).default(100);

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    API_PORT: z.coerce.number().int().positive().default(4000),
    API_LISTEN_HOST: z.string().min(1).default("0.0.0.0"),
    WEB_URL: z.string().url().default("http://localhost:3000"),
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
    GMAIL_REPLY_SYNC_REPEAT_MS: z.coerce.number().int().positive().optional(),
    MANAGER_SCHEDULE_SCAN_MS: z.coerce.number().int().min(60000).optional(),
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    GOOGLE_OAUTH_REFRESH_TOKEN: z.string().optional(),
    GOOGLE_REDIRECT_URI: z.string().optional(),
    GOOGLE_CALENDAR_DEFAULT_ID: z.string().optional(),
    GOOGLE_DRIVE_ROOT_FOLDER_ID: z.string().optional(),
    INTEGRATION_SECRETS_ENCRYPTION_KEY: z.string().optional(),
    ENABLE_QUEUE_WORKER: z.string().optional(),
    BANDSINTOWN_APP_ID: z.string().optional(),
    TICKETMASTER_API_KEY: z.string().optional(),
    GOOGLE_OPERATOR_REDIRECT_URI: z
      .string()
      .url()
      .default("http://localhost:4000/auth/operator/google/callback"),
    SIGNUP_MODE: z.enum(["invite_only", "open"]).default("invite_only"),
    // A blank value (e.g. `BOOTSTRAP_OWNER_EMAIL=` in .env) means "unset", not an invalid email.
    BOOTSTRAP_OWNER_EMAIL: z.preprocess(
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
    SOCIAL_MEDIA_DIR: z.string().optional(),
    BAND_ASSETS_DIR: z.string().optional(),
    SOCIAL_CAPTION_DAILY_CALL_LIMIT: socialCaptionDailyCallLimitSchema,
    META_APP_ID: z.string().optional(),
    META_APP_SECRET: z.string().optional(),
    YOUTUBE_CLIENT_ID: z.string().optional(),
    YOUTUBE_CLIENT_SECRET: z.string().optional(),
    YOUTUBE_PUBLISH_REDIRECT_URI: z.string().optional(),
    TIKTOK_CLIENT_KEY: z.string().optional(),
    TIKTOK_CLIENT_SECRET: z.string().optional()
  })
  .superRefine((data, ctx) => {
    if (data.AUTH_DEV_BYPASS && data.NODE_ENV === "production") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "AUTH_DEV_BYPASS cannot be enabled in production",
        path: ["AUTH_DEV_BYPASS"]
      });
    }
    if (data.NODE_ENV === "production") {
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
    if (data.LLM_BASE_URL) {
      const llmKey = data.LLM_API_KEY?.trim();
      if (!llmKey || llmKey === "replace-me") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "LLM_API_KEY is required when LLM_BASE_URL is set",
          path: ["LLM_API_KEY"]
        });
      }
      let endpoint: URL | null = null;
      try {
        endpoint = new URL(data.LLM_BASE_URL);
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "LLM_BASE_URL must be a valid absolute URL",
          path: ["LLM_BASE_URL"]
        });
      }
      if (endpoint) {
        const localHttp = endpoint.protocol === "http:" && (endpoint.hostname === "localhost" || endpoint.hostname === "127.0.0.1");
        if (data.NODE_ENV === "production") {
          if (endpoint.protocol !== "https:") {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: "LLM_BASE_URL must use https: in production",
              path: ["LLM_BASE_URL"]
            });
          }
        } else if (endpoint.protocol !== "https:" && !localHttp) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "LLM_BASE_URL may use http: only for localhost or 127.0.0.1 outside production",
            path: ["LLM_BASE_URL"]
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

export function validateEnv(config: Record<string, unknown>): StoryboardEnv {
  const parsed = envSchema.safeParse(config);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
      .join("; ");
    throw new Error(
      `StoryBoard env validation failed. Copy .env.example to .env and adjust. ${detail}`
    );
  }
  return parsed.data;
}
