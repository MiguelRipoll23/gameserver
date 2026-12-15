# Game server

A game server for multiplayer peer-to-peer games.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/MiguelRipoll23/gameserver)

Used by these games:

- [Hood Ball - 2D Rocket League inspired-game](https://hoodball.vercel.app)
- [Air Combat - 3D flight combat simulator](https://aircombat.vercel.app)

## Features

- User registration and authentication using device authenticator
- Optional guest login without a passkey, using recycled `Guest-NNNNNN` accounts (disabled by default)
- Secure cloud-based game configuration to update game settings remotely
- Server messages and notifications for connected players
- Matchmaking using token-based pairing with tunneling support
- Player and host identity verification
- Chat messages integrity using digital signatures
- Secure player score management
- Discord bot for management and moderation
- Anti-cheat rules with automatic violation reporting

## Configuration

The application runs on Cloudflare Workers, with `cloudflare.config.ts` as the source of truth for the Worker's bindings.

The Worker is deployed as a single `gameserver` Worker: the top-level return value is production, and the `ctx.isPreview` branch configures branch previews.

1. Configure the Worker variables and secrets listed in `.env.example`. Plain vars go in `cloudflare.config.ts`; secrets are set once with `cf workers secrets update <NAME> --worker gameserver --type secret_text`.
2. Create the resources declared in `cloudflare.config.ts`:
   - Production — `GAMESERVER_KV` and `HYPERDRIVE`.
   - Preview branch — a separate `GAMESERVER_KV` namespace and `HYPERDRIVE` configuration (same binding names) pointing at a staging database.
   - `WEBSOCKET_DURABLE_OBJECT` — declared via `exports`; no ID required. Previews share the deployed Worker's Durable Object namespace.
3. Connect the Worker to the repository in the Cloudflare dashboard (Settings → Builds), leave the build command empty, set the deploy command to `pnpm run deploy`, and set the preview command to `pnpm exec cf previews deploy`. Commit and push — Workers Builds creates or updates a preview for every non-production branch and deploys `main` to production.
4. Give previews their secrets. A preview does not inherit the Worker's secrets, and without `JWT_SECRET` every request answers `500 error code: 1101`. Put the values in a gitignored file and pass it to the deploy:
   ```sh
   cf previews deploy --preview-name <name> --secrets-file .dev.vars
   ```

### Guest login

Players can sign in without a passkey through `POST /api/v1/authentication/guest`, which returns the same payload as passkey authentication. The feature is **disabled by default** in code: unless `GUEST_LOGIN_ENABLED` is exactly `"true"` the endpoint responds with `403 GUEST_LOGIN_DISABLED`. `cloudflare.config.ts` enables it for production and previews; remove that line to turn it off.

- Guests get a server-assigned display name like `Guest-482913`. Display names starting with `guest` (case-insensitive) are reserved, so passkey registration rejects them with `DISPLAY_NAME_RESERVED`.
- Guest users are stored in the database (`users.is_guest`) and recycled: a guest is handed out again only when nobody is connected as it, it is not banned, and its previous access token has expired. Recycling revokes the previous holder's refresh tokens and clears their scores, roles and reports.
- Guests are excluded from the leaderboard and its "#1 player" announcements, and their access token carries a `guest: true` claim.
- `GUEST_MAX_POOL` (default `1000`) caps how many guest accounts exist. When all of them are in use the endpoint responds with `503 GUEST_CAPACITY_REACHED`.
- Guests cannot be upgraded to a passkey account.
- The endpoint is unauthenticated and creates rows, so add a [rate limiting rule](https://developers.cloudflare.com/waf/rate-limiting-rules/) for `/api/v1/authentication/guest` in Cloudflare.

### Database configuration

Provision a PostgreSQL database and create the `authenticated_user` role before running migrations. The deployed Worker connects through Cloudflare Hyperdrive, so the Worker itself never needs a `DATABASE_URL` secret — only the migration/CI commands (which run outside the Worker) connect to PostgreSQL directly.

#### Local configuration

Copy `.env.example` to `.env` and set:

- `DATABASE_URL` — used by the local migration commands (`pnpm run db:migrate` and `pnpm run predeploy`).
- `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` — used by `pnpm run dev` to emulate the `HYPERDRIVE` binding.

The `dev` script loads `.env` into the process environment, which is how the Cloudflare Vite plugin reads the local Hyperdrive connection string. The binding name stays `HYPERDRIVE` for production and previews, so the same variable works in every context.

#### CI/CD (production and preview builds)

Deployment runs through Cloudflare Workers Builds. The build command stays empty, and the deploy and preview commands run `cf` from the repository.

- Deploy command: `pnpm run deploy`, which runs `cf deploy`.
- Preview command: `pnpm exec cf previews deploy` (enable Preview Builds in Settings → Build). Every push to a non-production branch creates or updates that branch's preview and comments its URL on the pull request.

Migrations and Discord slash-command registration no longer run before a deploy. Run `pnpm run predeploy` yourself, or use `pnpm run predeploy && pnpm run deploy` as the deploy command when `DATABASE_URL` is set in the build environment. Workers Builds sets `DATABASE_URL` as a build variable: the production URL for `main`, the staging URL for previews. The build fails when it is missing. Preview deploys need `--secrets-file`; see step 4 above.

If the build cannot authenticate `cf`, add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as build variables in the Workers Builds settings. `cf` reads both, the same way Wrangler did.

Previews do not inherit production settings. Their KV and Hyperdrive bindings come from the `ctx.isPreview` branch, their secrets come from the `--secrets-file` passed to `cf previews deploy`, and they share the deployed Worker's Durable Object namespace. Cron triggers only run in production, so the nightly cleanup job does not run in previews. Delete a preview with `cf previews delete <name>`.

All secrets stay in the Cloudflare dashboard — nothing needs to be stored in GitHub.

## Management console

The management and moderation console (players, reports, bans, sessions, bots,
blocked words, anti-cheat rules, configuration) is a separate project:

- [`gameserver-console`](https://github.com/MiguelRipoll23/gameserver-console) — React console + Node/Hono console API.

This Worker only exposes what game clients need. Player-facing moderation
endpoints stay here (`POST /user-moderation/manual-report`,
`POST /user-moderation/automatic-report`, `GET /user-bans`), while every
management/moderation endpoint lives in the console backend.

The console reaches this Worker through a [service binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/)
to the `ConsoleEntrypoint` RPC class, which keeps realtime actions (kick on ban,
notifications, blocked-words cache refresh, anti-cheat broadcasts) working. The
binding lives in the console's `wrangler.jsonc` and only resolves for Workers on
the same Cloudflare account, so nothing is exposed publicly and no shared secret
is needed. Deploy this Worker before the console's first deploy.

## Contributing

I welcome contributions of all kinds! Whether you're fixing bugs, adding new
features, improving documentation, or suggesting enhancements, your efforts are
appreciated.

Play, Create & Share
