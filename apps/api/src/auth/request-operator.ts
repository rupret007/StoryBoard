import type { SessionPayloadV1 } from "./session-cookie";

export type RequestOperator = {
  id: string;
  email: string;
  name: string | null;
  /** True when the session came from Dev login; such a session never reaches a real Google account. */
  devBypass?: boolean;
};

declare module "fastify" {
  interface FastifyRequest {
    storyboardOperator?: RequestOperator;
    storyboardSession?: SessionPayloadV1;
  }
}
