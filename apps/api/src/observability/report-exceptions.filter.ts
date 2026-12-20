import { type ArgumentsHost, Catch, HttpException } from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import type { FastifyRequest } from "fastify";
import { captureApiError } from "./sentry";

/** The status Nest answers with, including `http-errors` style errors that carry their own status. */
export function exceptionStatus(exception: unknown) {
  if (exception instanceof HttpException) return exception.getStatus();
  if (exception && typeof exception === "object") {
    const { statusCode, message } = exception as { statusCode?: unknown; message?: unknown };
    if (typeof statusCode === "number" && message) return statusCode;
  }
  return 500;
}

/** Answers exactly as Nest would, then reports failures that were not the caller's fault (5xx). */
@Catch()
export class ReportExceptionsFilter extends BaseExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost) {
    super.catch(exception, host);
    if (host.getType() !== "http" || exceptionStatus(exception) < 500) return;
    const request = host.switchToHttp().getRequest<FastifyRequest | undefined>();
    const route = request?.routeOptions?.url;
    const headerArtist = request?.headers?.["x-artist-id"];
    const artistId = typeof headerArtist === "string" && headerArtist.trim()
      ? headerArtist.trim()
      : request?.storyboardSession?.currentArtistId ?? undefined;
    captureApiError(exception, {
      kind: "request",
      ...(request?.method ? { method: request.method } : {}),
      ...(route ? { route } : {}),
      ...(artistId ? { artistId } : {})
    });
  }
}
