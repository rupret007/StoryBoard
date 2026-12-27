import { sentryReleaseName } from "@storyboard/shared";
import pkg from "../../package.json";

/** The build id when one is baked in, otherwise the web app's package version. */
export const appVersion = sentryReleaseName(process.env.NEXT_PUBLIC_SENTRY_RELEASE) ?? pkg.version;
