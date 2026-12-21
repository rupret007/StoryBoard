type Owned = { artistId: string };

export function ownsPostRelations(artistId: string, post: {
  targets: { account: Owned | null }[];
  mediaAsset: Owned | null;
  approval: Owned | null;
  event?: Owned | null;
  sendLogs?: Owned[];
}) {
  return [post.mediaAsset, post.approval, post.event].every(row => !row || row.artistId === artistId)
    && post.targets.every(target => !target.account || target.account.artistId === artistId)
    && (post.sendLogs ?? []).every(log => log.artistId === artistId);
}
