import { ConsoleLogger } from "@nestjs/common";

export function apiLogger() {
  return process.env.NODE_ENV === "production"
    ? new ConsoleLogger({ colors: false })
    : undefined;
}
