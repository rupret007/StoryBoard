#!/bin/bash
set -Eeuo pipefail
umask 077
D="$HOME/storyboard-demo"
gh='/mnt/c/Program Files/GitHub CLI/gh.exe'
repo=rupret007/StoryBoard
export PATH="$D/toolchain/node/bin:$HOME/.local/bin:$PATH"
exec 8>"$D/run/auto-release.lock"
flock -n 8 || exit 0
[[ ! -f "$D/run/auto-release-in-progress" ]] || { echo "Interrupted release requires review"; exit 1; }
[[ ! -f "$D/run/auto-release-paused" ]] || { echo "Automatic releases paused pending incident review"; exit 0; }
info=$("$gh" run list -R "$repo" -w quality.yml -b main --event push -L 1 --json headSha,conclusion,status,databaseId)
sha=$(node -e 'const r=JSON.parse(process.argv[1])[0]; if(r?.status==="completed" && r.conclusion==="success" && /^[a-f0-9]{40}$/.test(r.headSha)) console.log(r.headSha)' "$info")
[[ -n "$sha" ]] || { echo 'Latest main Quality has not passed'; exit 0; }
main=$("$gh" api "repos/$repo/commits/main" --jq .sha | tr -d '\r')
[[ "$sha" == "$main" ]] || { echo 'Main changed; waiting for its checks'; exit 0; }
live=$(cat "$D/run/built.sha")
[[ "$sha" != "$live" ]] || { echo "Already deployed ${sha:0:8}"; exit 0; }
[[ ! -f "$D/run/auto-failed-$sha" ]] || { echo "Previous automatic attempt failed for ${sha:0:8}; review required"; exit 0; }
if [[ ${1:-} == --check ]]; then echo "Eligible ${sha:0:8}"; exit 0; fi
echo "Starting verified release ${sha:0:8}"
printf "%s\n" "$sha" > "$D/run/auto-release-in-progress"
if bash "$D/release-verified.sh" "$sha"; then
  rm -f -- "$D/run/auto-release-in-progress"
  echo "Automatic release verified ${sha:0:8}"
else
  result=$?
  touch "$D/run/auto-failed-$sha" "$D/run/auto-release-paused"
  rm -f -- "$D/run/auto-release-in-progress"
  echo "Automatic release stopped with status $result; all automatic releases paused for review"
  exit "$result"
fi
