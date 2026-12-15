import { bindings, defineConfig, exports, triggers } from "cf/config";

/**
 * Every var and secret the Worker reads is declared here.
 *
 * `cf` has no equivalent of Wrangler's `keep_vars: true`: a deploy removes every
 * var that this file does not declare, including vars set in the dashboard.
 *
 * `DISCORD_APPLICATION_ID` and `DATABASE_URL` are not listed: the Worker does
 * not read them. They stay as build variables for `pnpm run predeploy`.
 */

/** Values shared by production and previews. */
const sharedEnv = {
	// Secrets. Set each value once with
	// `cf workers secrets update <NAME> --worker gameserver --type secret_text`.
	// A deploy fails while a declared secret has no value.
	JWT_SECRET: bindings.secret(),
	// Optional in code: without it the server uses public ICE servers. Delete
	// this line if the secret does not exist on the Worker.
	CLOUDFLARE_CALLS_TOKEN: bindings.secret(),
	DISCORD_BOT_TOKEN: bindings.secret(),
	DISCORD_PUBLIC_KEY: bindings.secret(),

	// Plain vars.
	RP_NAME: bindings.text("Game server"), // passkey prompt title
	RP_ID: bindings.text("gameserver.miguelripoll23.workers.dev"), // WebAuthn domain
	GAME_URL: bindings.text("https://hoodball.vercel.app"), // public game URL
	// Credentials endpoint for the `e24f6f20...` TURN key.
	CLOUDFLARE_CALLS_URL: bindings.text(
		"https://rtc.live.cloudflare.com/v1/turn/keys/e24f6f204324d9e114dbf51cf999dea4/credentials/generate-ice-servers",
	),
	DISCORD_ALLOWED_ROLE_NAMES: bindings.text("moderator,manager"),
	// Enables POST /api/v1/authentication/guest. Disabled in code unless this is
	// exactly "true"; remove the line to turn guest login off.
	GUEST_LOGIN_ENABLED: bindings.text("true"),
	// Browsers only accept a foreign `rpId` from an origin in this list, so the
	// management console's own origin has to stay here. The Vercel entries are
	// the game clients and the previous console deployment.
	RP_ALLOWED_ORIGINS: bindings.text(
		"https://gameserver-console.miguelripoll23.workers.dev,https://gameserver-console.vercel.app,https://hoodball.vercel.app,https://aircombat.vercel.app,http://localhost:8080,http://localhost:5173",
	),
};

export default defineConfig((ctx) => {
	if (ctx.isPreview) {
		return {
			worker: {
				name: "gameserver",
				compatibilityDate: "2026-08-07",
				compatibilityFlags: ["nodejs_compat"],
				entrypoint: "src/main.ts",
				observability: {
					enabled: true,
				},
				// No `triggers` here: preview uploads reject them, and cron jobs run
				// in production only (the nightly cleanup does not run in previews).
				env: {
					...sharedEnv,
					HYPERDRIVE: bindings.hyperdrive({
						id: "2667e278a39346acb33074be05cba835",
					}),
					GAMESERVER_KV: bindings.kv({
						id: "0be91fae94a8424f85d489a3b1242f5b",
					}),
					// A named binding points at the deployed Worker, so previews
					// share its Durable Object namespace. Use `ctx.exports` in the
					// Worker to give each preview its own namespace.
					WEBSOCKET_DURABLE_OBJECT: bindings.durableObject({
						worker: "gameserver",
						exportName: "WebSocketDurableObject",
					}),
				},
				exports: {
					WebSocketDurableObject: exports.durableObject({
						storage: "sqlite",
					}),
				},
			},
		};
	}
	return {
		worker: {
			name: "gameserver",
			compatibilityDate: "2026-08-07",
			compatibilityFlags: ["nodejs_compat"],
			entrypoint: "src/main.ts",
			observability: {
				enabled: true,
			},
			triggers: [
				triggers.scheduled({
					schedule: "0 0 * * *",
				}),
			],
			env: {
				...sharedEnv,
				HYPERDRIVE: bindings.hyperdrive({
					id: "d82b1240ee88426890b56aa284666c08",
				}),
				GAMESERVER_KV: bindings.kv({
					id: "8c1d5c1b984f4cdf98ec8be7c2a123b1",
				}),
				WEBSOCKET_DURABLE_OBJECT: bindings.durableObject({
					worker: "gameserver",
					exportName: "WebSocketDurableObject",
				}),
			},
			exports: {
				WebSocketDurableObject: exports.durableObject({
					storage: "sqlite",
				}),
			},
		},
	};
});
