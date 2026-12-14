import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
	// The Worker serves these files from `./static`.
	publicDir: "./static",
	plugins: [cloudflare()],
});
