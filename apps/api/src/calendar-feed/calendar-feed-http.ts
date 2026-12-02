import type { FastifyError, FastifyReply, FastifyRequest, FastifyServerOptions } from "fastify";

export const calendarFeedPrivacyHeaders = {
  "cache-control": "no-store, private",
  "x-robots-tag": "noindex",
  "referrer-policy": "no-referrer"
};

function redactFeedUrl(url: string): string {
  const [, segment, remainder] = url.split("?", 1)[0]!.split("/", 3);
  const prefix = segment?.replace(/%([\da-f]{2})/gi, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)));
  return prefix === "calendar-feed" && remainder !== undefined
    ? "/calendar-feed/[redacted]"
    : url;
}

export const calendarFeedHttpOptions = {
  // Keep Fastify logging silent. Apply the serializer if request logging is enabled later.
  logger: {
    level: "silent",
    serializers: {
      req: (request: { method: string; url: string }) => ({
        method: request.method, url: redactFeedUrl(request.url)
      })
    }
  },
  frameworkErrors(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
    // Invalid percent-encoding or overlong parameters can fail before Nest routing.
    if (redactFeedUrl(request.url) !== request.url) {
      return reply.headers(calendarFeedPrivacyHeaders).code(404).send({ message: "Not Found", statusCode: 404 });
    }
    return reply.send(error);
  }
} satisfies FastifyServerOptions;
