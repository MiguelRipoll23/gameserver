import { bindings, defineConfig, exports, triggers } from "cf/config";

/**
 * Secret values live in Cloudflare secrets, not in this file.
 * The old Wrangler configuration set `keep_vars: true`; `cf` has no such
 * option, so vars that are set in the dashboard and are not listed below are
 * removed on deploy. Add every var that must survive a deploy here.
 */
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
				triggers: [
					triggers.scheduled({
						schedule: "0 0 * * *",
					}),
				],
				env: {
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
				RP_ALLOWED_ORIGINS: bindings.text(
					"https://gameserver-console.miguelripoll23.workers.dev,https://gameserver-console.vercel.app,https://hoodball.vercel.app,https://aircombat.vercel.app,http://localhost:8080,http://localhost:5173",
				),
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
