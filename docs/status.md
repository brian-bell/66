# Private service status

`GET /api/status/v1` is off by default. Enable it only after the service and its reader have been provisioned with a separate, randomly generated bearer of at least 256 bits. Keep it out of the checkout, logs, shell arguments and client storage. On the service use `STATUS_TOKEN_FILE` to point to an absolute path to a regular owner-only file outside the checkout, owned by the operating system account that runs 66 and containing the base64url or hex bearer on one line. Rotate by replacing the file and restarting the service with the existing configuration. Do not use `OWNER_TOKEN` or share the status bearer with browser code.

Use the existing private `HTTPS_ORIGIN` and proxy; do not expose another listener. The route requires the configured authority and a bearer, refuses browser Origin, and has no HEAD route. It does not check providers or initiate work. The status timestamp records when 66 assembled the snapshot; row timestamps describe only saved observations, not current provider availability. For schedules `nextDueAt` is the earliest recorded due time; in an overdue row it can be in the past. See the fixed response fields and codes in [`src/status.ts`](../src/status.ts).

## Check the running build

With status enabled, run this from the built checkout as the account that runs 66. Supply its existing configuration in the environment; the command also reads `.env` if present.

```sh
npm run status:check -- "$(git rev-parse --verify HEAD)"
```

This checks liveness and one authenticated snapshot over private HTTPS, including the revision captured when the serving build was built. It reports each function's evidence separately; missing evidence is not a liveness failure. If protected provisioning is not ready, leave the endpoint disabled and do not run the authenticated check or connect a reader.
