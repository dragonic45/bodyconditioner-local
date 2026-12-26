import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { thirdPartyNoticesPlugin } from "./scripts/lib/thirdPartyNotices.mjs";
import { clientFormatAssetsPlugin } from "./scripts/lib/clientFormatAssets.mjs";

export default defineConfig({
  build: {
    outDir: "dist/client",
  },
  optimizeDeps: {
    include: ["react", "react-dom/client"],
  },
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    allowedHosts: ["terminal.local"],
    fs: {
      // Cover query-bearing module requests as well as direct file requests.
      deny: ["**/.env*", "**/*.{crt,pem,key,p12,pfx,jks,keystore}*", "**/.git/**"],
    },
    warmup: {
      clientFiles: ["./src/main.jsx"],
    },
    watch: {
      ignored: ["**/src-tauri/**", "**/build-work/**", "**/dist/**"],
    },
  },
  plugins: [react(), thirdPartyNoticesPlugin(), clientFormatAssetsPlugin()],
});
