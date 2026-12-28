# Live release check — December 27, 2026

At 6:28 PM Central, two requests to [BandDuder health](https://bandduder.com/api/health)
returned HTTP 200 with `status: ok` and `release: 7b9a71f7`. That matched the
first eight characters of remote `main` at the time of the check
(`7b9a71f7fbb2bc54c031d96e5aff7dd57f4d071b`).

On December 26, the reported live commit `7915327b` was the parent of
`d2f65807`, then the tip of `main`. Live was one commit behind. The December 27
release includes both commits. The earlier gap had closed before this check.

To repeat the comparison, read the `release` field from the first command and
compare it with the first eight characters of the hash from the second.

```sh
curl -fsS https://bandduder.com/api/health
git ls-remote --exit-code origin refs/heads/main
```
