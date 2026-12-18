export type MetaPageCandidate = {
  id: string;
  name: string;
  accessToken: string;
  instagramBusinessId?: string | null;
  instagramUsername?: string | null;
};

export type MetaPageChoice = {
  id: string;
  name: string;
  instagramUsername: string | null;
};

export type MetaPagePlan =
  | { action: "none" }
  | { action: "bind"; page: MetaPageCandidate }
  | { action: "pick"; choices: MetaPageChoice[] };

/** One Page binds immediately. Several Pages wait for the owner to choose. */
export function planMetaPageBind(pages: readonly MetaPageCandidate[]): MetaPagePlan {
  const valid = pages.filter((page) => page.id.trim() && page.name.trim() && page.accessToken.trim());
  const first = valid[0];
  if (!first) return { action: "none" };
  if (valid.length === 1) return { action: "bind", page: first };
  return {
    action: "pick",
    choices: valid.map((page) => ({
      id: page.id,
      name: page.name,
      instagramUsername: page.instagramUsername?.trim() || null
    }))
  };
}

const CONNECT_ERRORS: Record<string, string> = {
  provider_authorization_failed: "The network refused the connection. Nothing was saved.",
  missing_code_or_state: "The connection link was incomplete. Start again from Social.",
  encryption_not_configured: "StoryBoard cannot store connection secrets yet. Nothing was saved.",
  invalid_state: "That connection link expired. Start again from Social.",
  session_mismatch: "Sign in as the owner who started the connection, then try again.",
  connect_failed: "The connection did not finish. Nothing was saved.",
  meta_select_one_page: "Facebook did not return a Page for this login. Nothing was saved.",
  meta_page_unavailable: "That Facebook Page could not be read. Nothing was saved.",
  page_selection_expired: "That Page list expired. Connect Facebook again.",
  page_selection_used: "That Page was already chosen. Connect Facebook again to pick a different Page."
};

export function socialConnectErrorMessage(code: string | null | undefined): string | null {
  if (!code?.trim()) return null;
  return CONNECT_ERRORS[code] ?? "The connection did not finish. Nothing was saved.";
}

export function socialConnectedMessage(provider: string | null | undefined): string | null {
  if (!provider?.trim()) return null;
  if (provider === "meta") return "Facebook and Instagram are connected for this band.";
  if (provider === "youtube_publish") return "YouTube is connected for this band.";
  if (provider === "page_selected") return "The Facebook Page you chose is connected for this band.";
  return "The account is connected for this band.";
}
