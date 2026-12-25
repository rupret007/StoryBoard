/**
 * The one sentence every approval screen shows a Manager when social posts wait for an Admin.
 * Null when nothing is kept from this person, so an Admin and a Bandmate never read it.
 */
export function waitingForAdminText(count: number | undefined): string | null {
  if (!count) return null;
  return `${count} social ${count === 1 ? "post is" : "posts are"} waiting for an Admin. Only an Admin can approve, run or check social posts.`;
}
