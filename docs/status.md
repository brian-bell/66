# Private service status

`GET /api/status/v1` is off by default. Enable it only after the service and its reader have been provisioned with a separate, randomly generated bearer of at least 256 bits. Keep it out of the checkout, logs, shell arguments and client storage. On the service use `STATUS_TOKEN_FILE` to point to an absolute path to a regular owner-only file outside the checkout, containing the base64url or hex bearer on one line. Rotate by replacing the file and restarting the service with the existing configuration. Do not use `OWNER_TOKEN` or share the status bearer with browser code.

Use the existing private `HTTPS_ORIGIN` and proxy; do not expose another listener. The route requires the configured authority and a bearer, refuses browser Origin, and has no HEAD route. It does not check providers or initiate work. The status timestamp records when 66 assembled the snapshot; row timestamps describe only saved observations, not current provider availability. For schedules `nextDueAt` is the earliest recorded due time; in an overdue row it can be in the past. See the fixed response fields and codes in [`src/status.ts`](../src/status.ts).

## Owner-managed update

Once protected provisioning is ready, set the file path in the existing service configuration. From the checkout on the service host, update the existing main branch and verify that it contains the merged commit before building:

```sh
cd "$HOME/dev/66"
git switch main && git pull --ff-only origin main &&
  git merge-base --is-ancestor "$MERGED_COMMIT" HEAD &&
  npm ci && npm run build
```

`MERGED_COMMIT` is the commit that landed on main, not the pull request branch tip. If the build succeeds, restart 66 the same way you normally do, with the same configuration. With that configuration available to the check (the command also reads `.env` if present), run:

```sh
npm run status:check -- "$(git rev-parse --verify HEAD)"
```

This checks liveness and one authenticated snapshot over private HTTPS, including the revision captured when the serving build was built. It reports each function's evidence separately; missing evidence is not a liveness failure. If protected provisioning is not ready, leave the endpoint disabled and do not run the authenticated check or connect a reader.
