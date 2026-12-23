import { SOCIAL_MEDIA_CHUNK_SIZE, tiktokFileUploadPlan, type SocialPlatform, type YouTubeReceipt } from "@storyboard/shared";
import { buildMultipartBody, readFileSlice } from "./social-media-bytes";
import {
  META_GRAPH_BASE,
  META_GRAPH_VIDEO_BASE,
  TIKTOK_INBOX_INIT_URL,
  TIKTOK_PHOTO_INIT_URL,
  YOUTUBE_API_BASE,
  YOUTUBE_OEMBED_URL,
  YOUTUBE_UPLOAD_URL,
  GOOGLE_TOKEN_URL,
  type SocialHttpFetch
} from "./social.constants";
import {
  completeYouTubeStatus,
  readYouTubeVideo,
  releaseExpired,
  releaseMatches,
  requestedStatus,
  YOUTUBE_MESSAGES,
  youtubeErrorCode,
  youtubeStatusUpdate,
  youtubeUploadSnippet,
  type YouTubeMessageCode,
  type YouTubePrior,
  type YouTubeReleaseInput,
  type YouTubeUploadWindow
} from "./youtube-video";

export type SocialPublishInput = {
  platform: SocialPlatform;
  caption: string;
  title?: string | undefined;
  tags?: string[] | undefined;
  mediaUrl?: string | undefined;
  mediaPath?: string | undefined;
  mediaByteSize?: number | undefined;
  mediaMimeType?: string | undefined;
  mediaKind?: "photo" | "video" | undefined;
  includeFacebookEvent?: boolean | undefined;
  facebookEventName?: string | undefined;
  facebookEventStartsAt?: string | undefined;
  facebookEventPlace?: string | undefined;
  /** Set only for an approved visibility choice. Absent means the original private upload. */
  youtube?: YouTubeReleaseInput | undefined;
  account: {
    externalAccountId: string;
    label: string;
    accessToken?: string | undefined;
    refreshToken?: string | undefined;
    clientId?: string | undefined;
    clientSecret?: string | undefined;
    instagramBusinessId?: string | undefined;
  };
};

export type SocialPublishResult = {
  success: boolean;
  isDraftOnly: boolean;
  /** Receipt evidence, never inferred from an upload/container id. */
  deliveryState?: "published" | "private_upload" | "processing" | "simulated" | "draft_only" | "unknown";
  externalPostId?: string;
  externalPostUrl?: string;
  responseCode?: number;
  errorMessage?: string;
  durationMs: number;
  requestSummary: Record<string, unknown>;
  /** Provider readback taken after the write. */
  youtube?: YouTubeReceipt;
};

export type YouTubeInspectInput = {
  account: SocialPublishInput["account"];
  /** Always from a saved receipt, never from the browser. */
  videoId?: string | undefined;
  prior?: YouTubePrior | undefined;
  window: YouTubeUploadWindow;
  /** What was uploaded. Used only when the upload response was lost. */
  upload: { caption: string; title?: string | undefined; tags?: string[] | undefined };
};
export type YouTubeInspection = { ok: true; receipt: YouTubeReceipt } | { ok: false; code: YouTubeMessageCode };

export interface SocialPlatformAdapter {
  readonly platform: SocialPlatform;
  readonly mode: "mock" | "real";
  publish(input: SocialPublishInput): Promise<SocialPublishResult>;
  validateAccount(input: SocialPublishInput): Promise<boolean>;
  /** Reads only. It can never upload or change a video. */
  inspectYouTube?(input: YouTubeInspectInput): Promise<YouTubeInspection>;
}

const defaultFetch: SocialHttpFetch = async (input, init) => {
  const request: RequestInit = { signal: AbortSignal.timeout(30_000) };
  if (init?.method) request.method = init.method;
  if (init?.headers) request.headers = init.headers;
  if (init?.body !== undefined) request.body = init.body;
  const response = await fetch(input, request);
  return {
    ok: response.ok,
    status: response.status,
    json: () => response.json() as Promise<unknown>,
    text: () => response.text(),
    headers: response.headers
  };
};

function readErrorMessage(_data: unknown, fallback: string): string {
  // Provider bodies and transport exceptions can echo access tokens and request URLs.
  return fallback;
}

function asRecord(data: unknown): Record<string, unknown> {
  return data && typeof data === "object" ? (data as Record<string, unknown>) : {};
}

export class MockSocialPlatformAdapter implements SocialPlatformAdapter {
  constructor(
    readonly platform: SocialPlatform,
    readonly mode: "mock" | "real" = "mock"
  ) {}

  async publish(input: SocialPublishInput): Promise<SocialPublishResult> {
    const start = Date.now();
    const draftOnly = this.platform === "tiktok";
    const id = `mock_${this.platform}_${Date.now().toString(36)}`;
    return {
      success: true,
      deliveryState: "simulated",
      isDraftOnly: draftOnly,
      externalPostId: id,
      responseCode: 200,
      durationMs: Date.now() - start,
      requestSummary: {
        platform: this.platform,
        account: input.account.externalAccountId,
        includeFacebookEvent: Boolean(input.includeFacebookEvent)
      }
    };
  }

  async validateAccount(input: SocialPublishInput): Promise<boolean> {
    return Boolean(input.account.externalAccountId);
  }
}

export class FacebookRealAdapter implements SocialPlatformAdapter {
  readonly platform = "facebook" as const;
  readonly mode = "real" as const;

  constructor(private readonly http: SocialHttpFetch = defaultFetch) {}

  async publish(input: SocialPublishInput): Promise<SocialPublishResult> {
    const start = Date.now();
    const token = input.account.accessToken;
    const pageId = input.account.externalAccountId;
    if (!token || !pageId) {
      return {
        success: false,
        isDraftOnly: false,
        errorMessage: "Facebook Page token or Page id is missing.",
        durationMs: Date.now() - start,
        requestSummary: { platform: "facebook" }
      };
    }

    try {
      if (input.includeFacebookEvent) {
        return this.fail(start, 400, null, "Facebook Event creation is unavailable until it has a separate durable approval and receipt. No request was sent.", false);
      }

      if (input.mediaKind === "video" && input.mediaPath && input.mediaByteSize) {
        return await this.publishLocalVideo(input, token, pageId, start);
      }
      if (input.mediaKind !== "video" && input.mediaPath && input.mediaByteSize) {
        return await this.publishLocalPhoto(input, token, pageId, start);
      }

      const mediaKind = input.mediaKind ?? "photo";
      const hasLocalMedia = Boolean(input.mediaPath && input.mediaByteSize);
      const hasHostedMedia = Boolean(input.mediaUrl?.trim());
      if (!hasLocalMedia && !hasHostedMedia) {
        return {
          success: false,
          isDraftOnly: false,
          errorMessage:
            mediaKind === "video"
              ? "Facebook video publish needs a local file or a hosted media URL. No request was sent."
              : "Facebook photo publish needs a local file or a hosted media URL. No request was sent.",
          durationMs: Date.now() - start,
          requestSummary: { platform: "facebook" }
        };
      }

      const endpoint =
        input.mediaKind === "video"
          ? `${META_GRAPH_BASE}/${pageId}/videos`
          : input.mediaUrl
            ? `${META_GRAPH_BASE}/${pageId}/photos`
            : `${META_GRAPH_BASE}/${pageId}/feed`;
      const body: Record<string, unknown> = { access_token: token };
      if (input.mediaKind === "video") {
        body.file_url = input.mediaUrl;
        body.description = input.caption;
      } else if (input.mediaUrl) {
        body.url = input.mediaUrl;
        body.caption = input.caption;
      } else {
        body.message = input.caption;
      }
      const posted = await this.postJson(endpoint, body);
      if (!posted.ok) {
        return this.fail(start, posted.status, posted.data, "Facebook publish failed");
      }
      return this.requireFacebookId(posted.status, posted.data, start, endpoint, pageId);
    } catch {
      return {
        success: false,
        deliveryState: "unknown",
        isDraftOnly: false,
        errorMessage: "Facebook publish could not be confirmed. Check the provider before trying again.",
        durationMs: Date.now() - start,
        requestSummary: { platform: "facebook" }
      };
    }
  }

  async validateAccount(input: SocialPublishInput): Promise<boolean> {
    const token = input.account.accessToken;
    const pageId = input.account.externalAccountId;
    if (!token || !pageId) return false;
    try {
      const response = await this.http(
        `${META_GRAPH_BASE}/${pageId}?fields=id,name`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!response.ok) return false;
      const data = asRecord(await response.json());
      return data.id === pageId;
    } catch {
      return false;
    }
  }

  private async publishLocalVideo(
    input: SocialPublishInput,
    token: string,
    pageId: string,
    start: number
  ): Promise<SocialPublishResult> {
    const started = await this.postForm(`${META_GRAPH_VIDEO_BASE}/${pageId}/videos`, {
      upload_phase: "start",
      file_size: String(input.mediaByteSize),
      access_token: token
    });
    if (!started.ok) return this.fail(start, started.status, started.data, "Facebook resumable start failed");
    const session = asRecord(started.data);
    const uploadSessionId = typeof session.upload_session_id === "string" ? session.upload_session_id : "";
    if (!uploadSessionId) {
      return {
        success: false,
        deliveryState: "unknown",
        isDraftOnly: false,
        errorMessage: "Facebook resumable start returned no upload_session_id. Nothing was marked posted.",
        durationMs: Date.now() - start,
        requestSummary: { platform: "facebook", step: "resumable_start" }
      };
    }
    const byteSize = input.mediaByteSize ?? 0;
    let offset = typeof session.start_offset === "string" ? Number(session.start_offset) : 0;
    let end = typeof session.end_offset === "string" ? Number(session.end_offset) : byteSize;
    const invalidOffsets = (from: number, to: number) =>
      !Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to < 0 || to > byteSize;
    if (invalidOffsets(offset, end)) {
      return {
        success: false,
        deliveryState: "unknown",
        isDraftOnly: false,
        errorMessage:
          "Facebook resumable transfer returned invalid offsets. Nothing was marked posted.",
        durationMs: Date.now() - start,
        requestSummary: { platform: "facebook", step: "resumable_transfer" }
      };
    }
    while (offset < end) {
      const chunk = await readFileSlice(input.mediaPath!, offset, end - offset);
      const part = buildMultipartBody(
        {
          upload_phase: "transfer",
          upload_session_id: uploadSessionId,
          start_offset: String(offset),
          access_token: token
        },
        {
          fieldName: "video_file_chunk",
          filename: "clip.mp4",
          mimeType: input.mediaMimeType ?? "video/mp4",
          bytes: chunk
        }
      );
      const transferred = await this.http(`${META_GRAPH_VIDEO_BASE}/${pageId}/videos`, {
        method: "POST",
        headers: { "Content-Type": part.contentType },
        body: part.body
      });
      const data = asRecord(await transferred.json());
      if (!transferred.ok) return this.fail(start, transferred.status, data, "Facebook resumable transfer failed");
      const nextOffset =
        typeof data.start_offset === "string" ? Number(data.start_offset) : end;
      const nextEnd = typeof data.end_offset === "string" ? Number(data.end_offset) : end;
      if (invalidOffsets(nextOffset, nextEnd)) {
        return {
          success: false,
          deliveryState: "unknown",
          isDraftOnly: false,
          errorMessage:
            "Facebook resumable transfer returned invalid offsets. Nothing was marked posted.",
          durationMs: Date.now() - start,
          requestSummary: { platform: "facebook", step: "resumable_transfer" }
        };
      }
      if (nextOffset <= offset && nextOffset < nextEnd) {
        return {
          success: false,
          deliveryState: "unknown",
          isDraftOnly: false,
          errorMessage:
            "Facebook resumable transfer offsets did not advance. Nothing was marked posted.",
          durationMs: Date.now() - start,
          requestSummary: { platform: "facebook", step: "resumable_transfer" }
        };
      }
      offset = nextOffset;
      end = nextEnd;
    }
    const finished = await this.postForm(`${META_GRAPH_VIDEO_BASE}/${pageId}/videos`, {
      upload_phase: "finish",
      upload_session_id: uploadSessionId,
      description: input.caption,
      access_token: token
    });
    if (!finished.ok) return this.fail(start, finished.status, finished.data, "Facebook resumable finish failed");
    const finishedData = asRecord(finished.data);
    return this.requireFacebookId(
      finished.status,
      finishedData.success === true && !finishedData.id && typeof session.video_id === "string"
        ? { ...finishedData, id: session.video_id }
        : finished.data,
      start,
      `${META_GRAPH_VIDEO_BASE}/${pageId}/videos`,
      pageId
    );
  }

  private async publishLocalPhoto(
    input: SocialPublishInput,
    token: string,
    pageId: string,
    start: number
  ): Promise<SocialPublishResult> {
    const bytes = await readFileSlice(input.mediaPath!, 0, input.mediaByteSize ?? 0);
    const part = buildMultipartBody(
      { caption: input.caption, access_token: token },
      {
        fieldName: "source",
        filename: "photo.jpg",
        mimeType: input.mediaMimeType ?? "image/jpeg",
        bytes
      }
    );
    const posted = await this.http(`${META_GRAPH_BASE}/${pageId}/photos`, {
      method: "POST",
      headers: { "Content-Type": part.contentType },
      body: part.body
    });
    const data = await posted.json();
    if (!posted.ok) return this.fail(start, posted.status, data, "Facebook photo upload failed");
    return this.requireFacebookId(
      posted.status,
      data,
      start,
      `${META_GRAPH_BASE}/${pageId}/photos`,
      pageId
    );
  }

  private requireFacebookId(
    status: number,
    data: unknown,
    start: number,
    endpoint: string,
    pageId: string
  ): SocialPublishResult {
    const record = asRecord(data);
    const postId = typeof record.post_id === "string" ? record.post_id.trim() : "";
    const id = postId || (typeof record.id === "string" ? record.id.trim() : "");
    if (!id) {
      return {
        success: false,
        deliveryState: "unknown",
        isDraftOnly: false,
        responseCode: status,
        errorMessage: "Facebook Graph API returned success without a post id. Nothing was marked posted.",
        durationMs: Date.now() - start,
        requestSummary: { platform: "facebook", endpoint }
      };
    }
    const shortId = id.includes("_") ? id.split("_")[1] : id;
    const published = endpoint.endsWith("/feed") || (endpoint.endsWith("/photos") && Boolean(postId));
    return {
      success: true,
      deliveryState: published ? "published" : "processing",
      isDraftOnly: false,
      externalPostId: id,
      ...(published ? { externalPostUrl: `https://www.facebook.com/permalink.php?story_fbid=${encodeURIComponent(shortId ?? id)}&id=${encodeURIComponent(pageId)}` } : {}),
      responseCode: status,
      durationMs: Date.now() - start,
      requestSummary: { platform: "facebook", endpoint }
    };
  }

  private fail(
    start: number,
    status: number,
    data: unknown,
    fallback: string,
    uncertain = true
  ): SocialPublishResult {
    return {
      success: false,
      ...(uncertain ? { deliveryState: "unknown" as const } : {}),
      isDraftOnly: false,
      responseCode: status,
      errorMessage: readErrorMessage(data, fallback),
      durationMs: Date.now() - start,
      requestSummary: { platform: "facebook" }
    };
  }

  private async postJson(url: string, body: Record<string, unknown>) {
    const response = await this.http(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    return { ok: response.ok, status: response.status, data: await response.json() };
  }

  private async postForm(url: string, fields: Record<string, string>) {
    const response = await this.http(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString()
    });
    return { ok: response.ok, status: response.status, data: await response.json() };
  }
}

const INSTAGRAM_CONTAINER_POLL_INTERVAL_MS = 2_000;
const INSTAGRAM_CONTAINER_POLL_MAX_ATTEMPTS = 30;

type InstagramContainerPollOptions = {
  intervalMs?: number;
  maxAttempts?: number;
};

export class InstagramRealAdapter implements SocialPlatformAdapter {
  readonly platform = "instagram" as const;
  readonly mode = "real" as const;

  constructor(
    private readonly http: SocialHttpFetch = defaultFetch,
    private readonly containerPoll: InstagramContainerPollOptions = {}
  ) {}

  async publish(input: SocialPublishInput): Promise<SocialPublishResult> {
    const start = Date.now();
    const token = input.account.accessToken;
    const igUserId = input.account.instagramBusinessId ?? input.account.externalAccountId;
    if (!token || !igUserId) {
      return {
        success: false,
        isDraftOnly: false,
        errorMessage: "Instagram business account id or token is missing.",
        durationMs: Date.now() - start,
        requestSummary: { platform: "instagram" }
      };
    }
    const canHostUrl = Boolean(input.mediaUrl?.startsWith("https://"));
    const canResumable = Boolean(input.mediaPath && input.mediaByteSize);
    if (!canHostUrl && !canResumable) {
      return {
        success: false,
        isDraftOnly: true,
        errorMessage: "Instagram needs a local file (resumable) or a public https URL. Nothing was published.",
        durationMs: Date.now() - start,
        requestSummary: { platform: "instagram" }
      };
    }

    try {
      const limit = await this.http(
        `${META_GRAPH_BASE}/${igUserId}/content_publishing_limit?fields=quota_usage,config`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (limit.ok) {
        const rows = asRecord(await limit.json()).data;
        const first = Array.isArray(rows) ? asRecord(rows[0]) : {};
        const usage = typeof first.quota_usage === "number" ? first.quota_usage : 0;
        const config = asRecord(first.config);
        const total = typeof config.quota_total === "number" ? config.quota_total : 50;
        if (usage >= total) {
          return {
            success: false,
            isDraftOnly: false,
            errorMessage: `Instagram content_publishing_limit is exhausted (${usage}/${total} in the current 24h window).`,
            durationMs: Date.now() - start,
            requestSummary: { platform: "instagram", quotaUsage: usage, quotaTotal: total }
          };
        }
      }

      const isVideo = input.mediaKind === "video";
      const useResumable = Boolean(isVideo && input.mediaPath && input.mediaByteSize);
      if (!isVideo && !canHostUrl) {
        return {
          success: false,
          isDraftOnly: false,
          errorMessage:
            "Instagram photos need a public https hosted URL (set API_URL to https). Local video uses resumable upload instead. Nothing was published.",
          durationMs: Date.now() - start,
          requestSummary: { platform: "instagram", step: "photo_hosted_url" }
        };
      }
      const containerBody: Record<string, unknown> = {
        caption: input.caption,
        access_token: token
      };
      if (isVideo) {
        containerBody.media_type = "REELS";
        containerBody.share_to_feed = true;
        if (useResumable) containerBody.upload_type = "resumable";
        else containerBody.video_url = input.mediaUrl;
      } else {
        containerBody.image_url = input.mediaUrl;
      }
      const container = await this.http(`${META_GRAPH_BASE}/${igUserId}/media`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(containerBody)
      });
      const containerData = asRecord(await container.json());
      if (!container.ok) {
        return {
          success: false,
          deliveryState: "unknown",
          isDraftOnly: false,
          responseCode: container.status,
          errorMessage: readErrorMessage(containerData, "Instagram media container failed"),
          durationMs: Date.now() - start,
          requestSummary: { platform: "instagram", step: "container" }
        };
      }
      const creationId = typeof containerData.id === "string" ? containerData.id.trim() : "";
      if (!creationId) {
        return {
          success: false,
          deliveryState: "unknown",
          isDraftOnly: false,
          responseCode: container.status,
          errorMessage: "Instagram media container was created without an id. Nothing was marked posted.",
          durationMs: Date.now() - start,
          requestSummary: { platform: "instagram", step: "container" }
        };
      }
      if (useResumable) {
        const uri = typeof containerData.uri === "string" ? containerData.uri : "";
        if (!uri) {
          return {
            success: false,
            deliveryState: "unknown",
            isDraftOnly: false,
            errorMessage: "Instagram resumable container did not return an upload uri. Nothing was marked posted.",
            durationMs: Date.now() - start,
            requestSummary: { platform: "instagram", step: "resumable_uri" }
          };
        }
        const total = input.mediaByteSize ?? 0;
        let offset = 0;
        while (offset < total) {
          const length = Math.min(SOCIAL_MEDIA_CHUNK_SIZE, total - offset);
          const uploaded = await this.http(uri, {
            method: "POST",
            headers: {
              Authorization: `OAuth ${token}`,
              offset: String(offset),
              file_size: String(total)
            },
            body: await readFileSlice(input.mediaPath!, offset, length)
          });
          if (!uploaded.ok) {
            return {
              success: false,
              deliveryState: "unknown",
              isDraftOnly: false,
              responseCode: uploaded.status,
              errorMessage: "Instagram resumable binary upload failed. Nothing was marked posted.",
              durationMs: Date.now() - start,
              requestSummary: { platform: "instagram", step: "resumable_put", offset }
            };
          }
          offset += length;
        }
      }
      if (isVideo) {
        const ready = await this.waitForContainer(creationId, token);
        if (!ready.ok) {
          return {
            success: false,
            deliveryState: "unknown",
            isDraftOnly: false,
            errorMessage: ready.error,
            durationMs: Date.now() - start,
            requestSummary: { platform: "instagram", step: "container_status" }
          };
        }
      }
      const publish = await this.http(`${META_GRAPH_BASE}/${igUserId}/media_publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ creation_id: creationId, access_token: token })
      });
      const publishData = asRecord(await publish.json());
      if (!publish.ok) {
        return {
          success: false,
          deliveryState: "unknown",
          isDraftOnly: false,
          responseCode: publish.status,
          errorMessage: readErrorMessage(publishData, "Instagram media_publish failed"),
          durationMs: Date.now() - start,
          requestSummary: { platform: "instagram", step: "publish" }
        };
      }
      const postId = typeof publishData.id === "string" ? publishData.id.trim() : "";
      if (!postId) {
        return {
          success: false,
          deliveryState: "unknown",
          isDraftOnly: false,
          responseCode: publish.status,
          errorMessage: "Instagram publish returned success without a post id. Nothing was marked posted.",
          durationMs: Date.now() - start,
          requestSummary: { platform: "instagram", step: "publish" }
        };
      }
      return {
        success: true,
        deliveryState: "published",
        isDraftOnly: false,
        externalPostId: postId,
        responseCode: publish.status,
        durationMs: Date.now() - start,
        requestSummary: { platform: "instagram", creationId }
      };
    } catch {
      return {
        success: false,
        deliveryState: "unknown",
        isDraftOnly: false,
        errorMessage: "Instagram publish could not be confirmed. Check the provider before trying again.",
        durationMs: Date.now() - start,
        requestSummary: { platform: "instagram" }
      };
    }
  }

  async validateAccount(input: SocialPublishInput): Promise<boolean> {
    const token = input.account.accessToken;
    const igUserId = input.account.instagramBusinessId ?? input.account.externalAccountId;
    if (!token || !igUserId) return false;
    try {
      const response = await this.http(
        `${META_GRAPH_BASE}/${igUserId}?fields=id,username`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!response.ok) return false;
      const data = asRecord(await response.json());
      return data.id === igUserId;
    } catch {
      return false;
    }
  }

  private async waitForContainer(
    creationId: string,
    token: string
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const intervalMs = this.containerPoll.intervalMs ?? INSTAGRAM_CONTAINER_POLL_INTERVAL_MS;
    const maxAttempts = this.containerPoll.maxAttempts ?? INSTAGRAM_CONTAINER_POLL_MAX_ATTEMPTS;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const response = await this.http(
        `${META_GRAPH_BASE}/${creationId}?fields=status_code`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!response.ok) {
        return { ok: false, error: "Instagram video container status could not be read. Nothing was marked posted." };
      }
      const status = asRecord(await response.json()).status_code;
      if (status === "FINISHED" || status === "PUBLISHED") return { ok: true };
      if (status === "ERROR" || status === "EXPIRED") {
        return {
          ok: false,
          error: "Instagram video container failed during processing. Nothing was marked posted."
        };
      }
      if (attempt < maxAttempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
      }
    }
    return {
      ok: false,
      error: "Instagram video container is not ready. Nothing was marked posted."
    };
  }
}

class YouTubeReleaseExpired extends Error {}

type YouTubeAuth = { token: string };
type YouTubeAccountInput = Pick<SocialPublishInput, "account">;

export class YouTubeRealAdapter implements SocialPlatformAdapter {
  readonly platform = "youtube" as const;
  readonly mode = "real" as const;

  constructor(private readonly http: SocialHttpFetch = defaultFetch) {}

  async publish(input: SocialPublishInput): Promise<SocialPublishResult> {
    const start = Date.now();
    if (input.youtube?.source) return this.releaseExisting(input, input.youtube, input.youtube.source, start);
    if (!input.mediaPath || !input.mediaByteSize || input.mediaKind !== "video") {
      return {
        success: false,
        isDraftOnly: true,
        errorMessage: "YouTube upload needs a completed local video file. No request was sent.",
        durationMs: Date.now() - start,
        requestSummary: { platform: "youtube" }
      };
    }
    let accessToken: string;
    try {
      accessToken = await this.accessToken(input);
    } catch {
      return {
        success: false,
        isDraftOnly: true,
        errorMessage: this.youtubeOAuthRefreshAvailable(input)
          ? "YouTube OAuth token refresh failed before upload."
          : "YouTube OAuth token or client credentials are missing.",
        durationMs: Date.now() - start,
        requestSummary: { platform: "youtube", step: "oauth" }
      };
    }
    {
      // Prove the login still controls the approved channel before any bytes move.
      const auth = { token: accessToken };
      let problem: YouTubeMessageCode | null;
      try {
        problem = await this.channelProblem(input, auth);
      } catch {
        problem = "unreachable";
      }
      if (!problem && releaseExpired(input.youtube)) problem = "expired";
      if (problem) return this.refuse(start, problem);
      accessToken = auth.token;
    }
    try {
      const initBody = JSON.stringify({
        snippet: youtubeUploadSnippet(input),
        status: {
          ...requestedStatus(input.youtube),
          selfDeclaredMadeForKids: false
        }
      });
      const initResumable = async (token: string) =>
        this.http(`${YOUTUBE_UPLOAD_URL}?uploadType=resumable&part=snippet,status`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            "X-Upload-Content-Type": input.mediaMimeType ?? "video/*",
            ...(input.mediaByteSize
              ? { "X-Upload-Content-Length": String(input.mediaByteSize) }
              : {})
          },
          body: initBody
        });
      let init = await initResumable(accessToken);
      if (
        !init.ok &&
        init.status === 401 &&
        this.youtubeOAuthRefreshAvailable(input)
      ) {
        try {
          accessToken = await this.refreshYouTubeAccessToken(input);
          const refreshed = { token: accessToken };
          const problem = await this.channelProblem(input, refreshed);
          if (problem) return this.refuse(start, problem);
          accessToken = refreshed.token;
          if (releaseExpired(input.youtube)) return this.refuse(start, "expired");
          init = await initResumable(accessToken);
        } catch {
          return {
            success: false,
            isDraftOnly: true,
            errorMessage: "YouTube OAuth token refresh failed before upload.",
            durationMs: Date.now() - start,
            requestSummary: { platform: "youtube", step: "oauth" }
          };
        }
      }
      const location = init.headers.get("location") ?? init.headers.get("Location");
      if (!init.ok && init.status >= 400 && init.status < 500 && init.status !== 408) {
        // No session was opened, so no video can exist.
        return this.refuse(start, youtubeErrorCode(init.status, await init.json().catch(() => null)));
      }
      if (!init.ok || !location) {
        return {
          success: false,
          deliveryState: "unknown",
          isDraftOnly: false,
          responseCode: init.status,
          errorMessage: "YouTube resumable upload session did not return a Location. Nothing was marked posted.",
          durationMs: Date.now() - start,
          requestSummary: { platform: "youtube", step: "resumable_init" }
        };
      }
      const session = new URL(location);
      const endpoint = new URL(YOUTUBE_UPLOAD_URL);
      if (session.origin !== endpoint.origin || session.pathname !== endpoint.pathname ||
          session.username || session.password || !session.searchParams.get("upload_id")) {
        return this.refuse(start, "unconfirmed");
      }
      const uploaded = await this.putYouTubeBytes(location, accessToken, input);
      const data = asRecord(await uploaded.json());
      const id = typeof data.id === "string" ? data.id.trim() : "";
      if (!uploaded.ok || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
        return {
          success: false,
          deliveryState: "unknown",
          isDraftOnly: false,
          responseCode: uploaded.status,
          errorMessage: "YouTube videos.insert returned no video id. Check YouTube Studio before any further action.",
          durationMs: Date.now() - start,
          requestSummary: { platform: "youtube", step: "upload" }
        };
      }
      const receipt = await this.readback(input, { token: accessToken }, id, {
        window: { from: start - 5 * 60_000, to: Date.now() + 5 * 60_000 }
      });
      const snippet = youtubeUploadSnippet(input);
      const drift = receipt && (receipt.madeForKids !== false || receipt.title !== snippet.title ||
        receipt.description !== snippet.description || JSON.stringify(receipt.tags) !== JSON.stringify(snippet.tags));
      return this.settle(start, input.youtube, id, drift ? { ...receipt, approvalMismatch: true } : receipt, uploaded.status, "upload");
    } catch (error) {
      if (error instanceof YouTubeReleaseExpired) return this.refuse(start, "expired_upload");
      return {
        success: false,
        deliveryState: "unknown",
        isDraftOnly: false,
        errorMessage: YOUTUBE_MESSAGES.unconfirmed,
        durationMs: Date.now() - start,
        requestSummary: { platform: "youtube" }
      };
    }
  }

  async inspectYouTube(input: YouTubeInspectInput): Promise<YouTubeInspection> {
    // Similar title, upload time and channel do not establish the video's identity.
    if (!input.videoId) return { ok: false, code: "upload_unverified" };
    const auth: YouTubeAuth = { token: "" };
    try {
      auth.token = await this.accessToken(input);
    } catch {
      return { ok: false, code: "reconnect" };
    }
    try {
      const problem = await this.channelProblem(input, auth);
      if (problem) return { ok: false, code: problem };
      const read = await this.readVideos(input, auth, [input.videoId]);
      if (!read.ok) return read;
      if (!read.items.length) {
        return { ok: true, receipt: {
          version: 1, videoId: input.videoId, channelId: input.account.externalAccountId, state: "missing",
          checkedAt: new Date().toISOString(), processing: false, madeForKids: null,
          title: input.upload.title ?? "", description: "", tags: [], metadataHash: null,
          neverPublished: false, matched: false, restrictions: [], watchPage: "not_checked"
        } };
      }
      const receipt = readYouTubeVideo(read.items[0], { prior: input.prior, window: input.window });
      if (!receipt || receipt.videoId !== input.videoId) return { ok: false, code: "unconfirmed" };
      if (receipt.channelId !== input.account.externalAccountId) return { ok: false, code: "channel_mismatch" };
      return { ok: true, receipt: await this.withWatchPage(receipt) };
    } catch {
      return { ok: false, code: "unreachable" };
    }
  }

  /** Changes visibility on an upload BandDuder already made. It never sends video bytes. */
  private async releaseExisting(
    input: SocialPublishInput,
    release: YouTubeReleaseInput,
    source: NonNullable<YouTubeReleaseInput["source"]>,
    start: number
  ): Promise<SocialPublishResult> {
    const auth: YouTubeAuth = { token: "" };
    try {
      auth.token = await this.accessToken(input);
    } catch {
      return this.refuse(start, "reconnect");
    }
    const prior = { publishedAt: source.publishedAt, neverPublished: true };
    let before: unknown;
    let current: YouTubeReceipt | null;
    try {
      const problem = await this.channelProblem(input, auth);
      if (problem) return this.refuse(start, problem);
      const verifiedToken = auth.token;
      const read = await this.readVideos(input, auth, [source.videoId]);
      if (verifiedToken !== auth.token) return this.refuse(start, "reconnect");
      if (!read.ok) return this.refuse(start, read.code);
      before = read.items[0];
      if (!before) return this.refuse(start, "source_missing");
      current = readYouTubeVideo(before, { prior });
    } catch {
      return this.refuse(start, "unreachable");
    }
    if (!current || current.videoId !== source.videoId || current.channelId !== input.account.externalAccountId) {
      return this.refuse(start, "channel_mismatch");
    }
    if (current.state !== "private" || !current.neverPublished) return this.refuse(start, "not_private");
    if (current.metadataHash !== source.metadataHash || current.madeForKids !== source.madeForKids) {
      return this.refuse(start, "drifted");
    }
    // Keeping a private video private needs no write. The fresh read is the receipt.
    if (release.visibility === "private") return this.settle(start, release, source.videoId, current, 200, "readback");
    if (!completeYouTubeStatus(before)) return this.refuse(start, "incomplete");
    if (releaseExpired(release)) return this.refuse(start, "expired");

    let uncertain = false;
    let status = 0;
    try {
      const response = await this.authed(input, auth, `${YOUTUBE_API_BASE}/videos?part=status`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: source.videoId, status: youtubeStatusUpdate(before, release) })
      });
      status = response.status;
      if (!response.ok) {
        if (status >= 400 && status < 500 && status !== 408) {
          return this.refuse(start, youtubeErrorCode(status, await response.json().catch(() => null)));
        }
        uncertain = true;
      }
    } catch {
      uncertain = true;
    }
    let after = await this.readback(input, auth, source.videoId, { prior });
    // A lost request may still land. Do not record "still private" as an answer.
    if (uncertain && after?.state === "private" && !releaseMatches(release, after)) after = null;
    if (after && after.metadataHash !== source.metadataHash) after = { ...after, approvalMismatch: true };
    return this.settle(start, release, source.videoId, after, status, "visibility_update");
  }

  private refuse(start: number, code: YouTubeMessageCode): SocialPublishResult {
    return {
      success: false,
      isDraftOnly: false,
      errorMessage: YOUTUBE_MESSAGES[code],
      durationMs: Date.now() - start,
      requestSummary: { platform: "youtube", step: code }
    };
  }

  /** Turns the readback, not the request, into the recorded delivery state. */
  private settle(
    start: number,
    release: YouTubeReleaseInput | undefined,
    videoId: string,
    receipt: YouTubeReceipt | null,
    responseCode: number,
    action: string
  ): SocialPublishResult {
    const base: Pick<SocialPublishResult, "externalPostId" | "responseCode" | "durationMs" | "youtube" | "requestSummary"> = {
      externalPostId: videoId,
      ...(responseCode ? { responseCode } : {}),
      durationMs: Date.now() - start,
      ...(receipt ? { youtube: receipt } : {}),
      requestSummary: {
        platform: "youtube", action, ...requestedStatus(release),
        ...(receipt ? { youtubeState: receipt.state } : {})
      }
    };
    const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
    if (!receipt) {
      return { ...base, success: false, deliveryState: "unknown", isDraftOnly: false, errorMessage: YOUTUBE_MESSAGES.unconfirmed };
    }
    if (receipt.state === "failed") {
      return { ...base, success: false, isDraftOnly: false, errorMessage: YOUTUBE_MESSAGES.processing_failed };
    }
    if (!releaseMatches(release, receipt)) {
      return { ...base, youtube: { ...receipt, approvalMismatch: true }, success: false,
        deliveryState: "unknown", isDraftOnly: false, errorMessage: YOUTUBE_MESSAGES.not_applied };
    }
    if (receipt.state === "public") {
      return { ...base, success: true, deliveryState: "published", isDraftOnly: false, externalPostUrl: watchUrl };
    }
    return {
      ...base,
      success: true,
      deliveryState: receipt.state === "processing" ? "processing" : "private_upload",
      isDraftOnly: true,
      // An unlisted link grants access, so it is not copied into approval results.
      ...(receipt.state === "unlisted" ? {} : { externalPostUrl: watchUrl })
    };
  }

  private async authed(
    input: YouTubeAccountInput,
    auth: YouTubeAuth,
    url: string,
    init: { method?: string; headers?: Record<string, string>; body?: string } = {}
  ) {
    const request = () => this.http(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${auth.token}` } });
    const response = await request();
    // Refresh reads only. A visibility change requires a fresh channel and time check.
    if ((init.method ?? "GET") !== "GET" || response.status !== 401 || !this.youtubeOAuthRefreshAvailable(input)) return response;
    auth.token = await this.refreshYouTubeAccessToken(input);
    return request();
  }

  private async channelProblem(input: YouTubeAccountInput, auth: YouTubeAuth): Promise<YouTubeMessageCode | null> {
    const response = await this.authed(input, auth, `${YOUTUBE_API_BASE}/channels?part=id&mine=true`);
    const data = await response.json();
    if (!response.ok) return youtubeErrorCode(response.status, data);
    const items = asRecord(data).items;
    const channelId = input.account.externalAccountId.trim();
    return channelId && Array.isArray(items) && items.length === 1 && asRecord(items[0]).id === channelId
      ? null : "channel_mismatch";
  }

  private async readVideos(input: YouTubeAccountInput, auth: YouTubeAuth, ids: string[]): Promise<
    { ok: true; items: unknown[] } | { ok: false; code: YouTubeMessageCode }
  > {
    const response = await this.authed(input, auth,
      `${YOUTUBE_API_BASE}/videos?part=snippet,status,contentDetails&id=${ids.map(encodeURIComponent).join(",")}`);
    const data = await response.json();
    if (!response.ok) return { ok: false, code: youtubeErrorCode(response.status, data) };
    const items = asRecord(data).items;
    if (!Array.isArray(items) || items.length > ids.length) return { ok: false, code: "unconfirmed" };
    return { ok: true, items };
  }

  private async readback(
    input: YouTubeAccountInput,
    auth: YouTubeAuth,
    videoId: string,
    evidence: { prior?: YouTubePrior; window?: YouTubeUploadWindow }
  ): Promise<YouTubeReceipt | null> {
    try {
      const read = await this.readVideos(input, auth, [videoId]);
      if (!read.ok) return null;
      const receipt = readYouTubeVideo(read.items[0], evidence);
      if (!receipt || receipt.videoId !== videoId || receipt.channelId !== input.account.externalAccountId) return null;
      return await this.withWatchPage(receipt);
    } catch {
      return null;
    }
  }

  /** Extra public evidence only. A failed page check never overrides the API state. */
  private async withWatchPage(receipt: YouTubeReceipt): Promise<YouTubeReceipt> {
    if (receipt.state !== "public") return receipt;
    const watch = encodeURIComponent(`https://www.youtube.com/watch?v=${receipt.videoId}`);
    try {
      const response = await this.http(`${YOUTUBE_OEMBED_URL}?format=json&url=${watch}`);
      return { ...receipt, watchPage: response.ok ? "reachable" : "unconfirmed" };
    } catch {
      return { ...receipt, watchPage: "unconfirmed" };
    }
  }

  async validateAccount(input: SocialPublishInput): Promise<boolean> {
    try {
      return (await this.channelProblem(input, { token: await this.accessToken(input) })) === null;
    } catch {
      return false;
    }
  }

  private async putYouTubeBytes(
    location: string,
    accessToken: string,
    input: SocialPublishInput
  ) {
    if (input.mediaPath && input.mediaByteSize) {
      let offset = 0;
      let last: Awaited<ReturnType<SocialHttpFetch>> | null = null;
      while (offset < input.mediaByteSize) {
        const length = Math.min(SOCIAL_MEDIA_CHUNK_SIZE, input.mediaByteSize - offset);
        const chunk = await readFileSlice(input.mediaPath, offset, length);
        // YouTube publishes at once when publishAt is already past. Stop before the video can complete.
        if (releaseExpired(input.youtube)) throw new YouTubeReleaseExpired();
        last = await this.http(location, {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": input.mediaMimeType ?? "video/*",
            "Content-Range": `bytes ${offset}-${offset + length - 1}/${input.mediaByteSize}`
          },
          body: chunk
        });
        if (!last.ok && last.status !== 308) return last;
        const next = offset + length;
        if (next < input.mediaByteSize) {
          if (last.status !== 308 || last.headers.get("range") !== `bytes=0-${next - 1}`) {
            throw new Error("YouTube did not acknowledge the exact byte range.");
          }
        } else if (!last.ok) {
          throw new Error("YouTube did not confirm the final byte range.");
        }
        offset = next;
      }
      if (!last) {
        return {
          ok: false,
          status: 400,
          json: async () => ({}),
          text: async () => "",
          headers: { get: () => null }
        };
      }
      return last;
    }
    throw new Error("A completed local video file is required.");
  }

  private youtubeOAuthRefreshAvailable(input: YouTubeAccountInput): boolean {
    const refresh = input.account.refreshToken?.trim();
    const clientId = input.account.clientId?.trim();
    const clientSecret = input.account.clientSecret?.trim();
    return Boolean(
      refresh &&
        refresh !== "replace-me" &&
        clientId &&
        clientSecret &&
        clientId !== "replace-me" &&
        clientSecret !== "replace-me"
    );
  }

  private async refreshYouTubeAccessToken(
    input: YouTubeAccountInput
  ): Promise<string> {
    const refresh = input.account.refreshToken?.trim();
    if (!refresh || refresh === "replace-me") {
      throw new Error("YouTube OAuth refresh token is missing.");
    }
    const clientId = input.account.clientId?.trim();
    const clientSecret = input.account.clientSecret?.trim();
    if (
      !clientId ||
      !clientSecret ||
      clientId === "replace-me" ||
      clientSecret === "replace-me"
    ) {
      throw new Error("YouTube OAuth client credentials are missing.");
    }
    const response = await this.http(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refresh,
        grant_type: "refresh_token"
      }).toString()
    });
    const data = asRecord(await response.json());
    if (!response.ok || typeof data.access_token !== "string") {
      throw new Error(readErrorMessage(data, "YouTube OAuth token refresh failed"));
    }
    return data.access_token;
  }

  private async accessToken(input: YouTubeAccountInput): Promise<string> {
    const direct = input.account.accessToken?.trim();
    if (direct && direct !== "replace-me") return direct;
    return this.refreshYouTubeAccessToken(input);
  }
}

export class TikTokRealAdapter implements SocialPlatformAdapter {
  readonly platform = "tiktok" as const;
  readonly mode = "real" as const;

  constructor(private readonly http: SocialHttpFetch = defaultFetch) {}

  async publish(input: SocialPublishInput): Promise<SocialPublishResult> {
    const start = Date.now();
    const token = input.account.accessToken;
    if (!token) {
      return {
        success: false,
        isDraftOnly: true,
        errorMessage: "TikTok access token is missing.",
        durationMs: Date.now() - start,
        requestSummary: { platform: "tiktok" }
      };
    }
    const hasLocalFile = Boolean(input.mediaPath && input.mediaByteSize);
    if (!hasLocalFile && !input.mediaUrl?.startsWith("https://")) {
      return {
        success: false,
        isDraftOnly: true,
        errorMessage: "TikTok inbox draft needs a local file (FILE_UPLOAD) or an https media URL.",
        durationMs: Date.now() - start,
        requestSummary: { platform: "tiktok" }
      };
    }
    try {
      const isPhoto = input.mediaKind === "photo";
      const fileUpload = hasLocalFile;
      if (isPhoto && fileUpload) {
        return {
          success: false,
          isDraftOnly: true,
          errorMessage: "TikTok photo uploads require a verified hosted URL. Local photo transfer is unavailable. No request was sent.",
          durationMs: Date.now() - start,
          requestSummary: { platform: "tiktok", mode: "photo" }
        };
      }
      const url = isPhoto ? TIKTOK_PHOTO_INIT_URL : TIKTOK_INBOX_INIT_URL;
      const plan = fileUpload ? tiktokFileUploadPlan(input.mediaByteSize ?? 0) : null;
      const body = isPhoto
        ? {
            post_info: { title: input.title ?? input.caption.slice(0, 90), description: input.caption },
            source_info: fileUpload
              ? {
                  source: "FILE_UPLOAD",
                  photo_cover_index: 0,
                  photo_images: []
                }
              : {
                  source: "PULL_FROM_URL",
                  photo_cover_index: 0,
                  photo_images: [input.mediaUrl]
                },
            post_mode: "MEDIA_UPLOAD",
            media_type: "PHOTO"
          }
        : fileUpload && plan
          ? {
              source_info: {
                source: "FILE_UPLOAD",
                video_size: plan.videoSize,
                chunk_size: plan.chunkSize,
                total_chunk_count: plan.totalChunkCount
              }
            }
          : {
              source_info: { source: "PULL_FROM_URL", video_url: input.mediaUrl }
            };
      const response = await this.http(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(body)
      });
      const payload = asRecord(await response.json());
      const data = asRecord(payload.data);
      const error = asRecord(payload.error);
      const publishId = typeof data.publish_id === "string" ? data.publish_id.trim() : "";
      const uploadUrl = typeof data.upload_url === "string" ? data.upload_url : "";
      if (!response.ok || error.code && error.code !== "ok" || !publishId) {
        return {
          success: false,
          deliveryState: "unknown",
          isDraftOnly: true,
          responseCode: response.status,
          errorMessage: "TikTok inbox init failed or returned no publish_id. Nothing was marked posted.",
          durationMs: Date.now() - start,
          requestSummary: { platform: "tiktok", mode: "inbox_draft" }
        };
      }
      if (fileUpload && plan) {
        if (!uploadUrl) {
          return {
            success: false,
            deliveryState: "unknown",
            isDraftOnly: true,
            errorMessage: "TikTok FILE_UPLOAD init returned no upload_url. Nothing was marked posted.",
            durationMs: Date.now() - start,
            requestSummary: { platform: "tiktok", mode: "file_upload" }
          };
        }
        for (const chunk of plan.chunks) {
          const bytes = await readFileSlice(input.mediaPath!, chunk.start, chunk.length);
          const put = await this.http(uploadUrl, {
            method: "PUT",
            headers: {
              "Content-Type": input.mediaMimeType ?? "video/mp4",
              "Content-Length": String(chunk.length),
              "Content-Range": `bytes ${chunk.start}-${chunk.endExclusive - 1}/${plan.videoSize}`
            },
            body: bytes
          });
          if (!put.ok) {
            return {
              success: false,
              deliveryState: "unknown",
              isDraftOnly: true,
              responseCode: put.status,
              errorMessage: "TikTok FILE_UPLOAD chunk failed. Nothing was marked posted.",
              durationMs: Date.now() - start,
              requestSummary: { platform: "tiktok", mode: "file_upload", offset: chunk.start }
            };
          }
        }
      }
      return {
        success: true,
        deliveryState: "processing",
        isDraftOnly: true,
        externalPostId: publishId,
        responseCode: response.status,
        durationMs: Date.now() - start,
        requestSummary: {
          platform: "tiktok",
          mode: fileUpload ? "file_upload_inbox_draft" : "inbox_draft"
        }
      };
    } catch {
      return {
        success: false,
        deliveryState: "unknown",
        isDraftOnly: true,
        errorMessage: "TikTok inbox upload could not be confirmed. Check the provider before trying again.",
        durationMs: Date.now() - start,
        requestSummary: { platform: "tiktok" }
      };
    }
  }

  async validateAccount(input: SocialPublishInput): Promise<boolean> {
    try {
      const token = input.account.accessToken?.trim();
      const openId = input.account.externalAccountId?.trim();
      if (!token || !openId || token === "replace-me") return false;
      const response = await this.http(
        "https://open.tiktokapis.com/v2/user/info/?fields=open_id",
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!response.ok) return false;
      const payload = asRecord(await response.json());
      const error = asRecord(payload.error);
      if (error.code && error.code !== "ok") return false;
      const user = asRecord(asRecord(payload.data).user);
      return user.open_id === openId;
    } catch {
      return false;
    }
  }
}

export type SocialAdapterRegistry = Record<SocialPlatform, SocialPlatformAdapter>;

export function mockSocialAdapters(): SocialAdapterRegistry {
  return {
    facebook: new MockSocialPlatformAdapter("facebook"),
    instagram: new MockSocialPlatformAdapter("instagram"),
    youtube: new MockSocialPlatformAdapter("youtube"),
    tiktok: new MockSocialPlatformAdapter("tiktok")
  };
}

export function buildSocialAdapterRegistry(input: {
  mode: "mock" | "real";
  http?: SocialHttpFetch;
}): SocialAdapterRegistry {
  if (input.mode !== "real") return mockSocialAdapters();
  const http = input.http ?? defaultFetch;
  return {
    facebook: new FacebookRealAdapter(http),
    instagram: new InstagramRealAdapter(http),
    youtube: new YouTubeRealAdapter(http),
    tiktok: new TikTokRealAdapter(http)
  };
}
