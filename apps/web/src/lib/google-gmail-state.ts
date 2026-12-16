export const GMAIL_COMPOSE_SCOPE = "https://www.googleapis.com/auth/gmail.compose";

type Connection = {
  status: string;
  hasEncryptedSecrets: boolean;
  scopes?: string[];
  reconnectRequired?: boolean;
  readAccessNeeded?: boolean;
};

export function gmailBannerState(conn: Connection): "connected" | "absent" | "reconnect" {
  if (conn.status === "reconnect_required" || (conn.reconnectRequired && !conn.readAccessNeeded)) return "reconnect";
  if (conn.status !== "active" || !conn.hasEncryptedSecrets) return "absent";
  // Inbox-read permission can be missing while Gmail compose is still usable.
  if (conn.scopes !== undefined) return conn.scopes.includes(GMAIL_COMPOSE_SCOPE) ? "connected" : "reconnect";
  return conn.reconnectRequired ? "reconnect" : "connected";
}
