import path from "node:path";
import { fileURLToPath } from "node:url";

import { nimiAppVitePlugin } from "@nimiplatform/app-tools/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import svgrPlugin from "vite-plugin-svgr";

const appDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(appDir, "..");

export default defineConfig(({ command, mode }) => {
  const envVars = loadEnv(mode, repoRoot);
  const isWebCarrier =
    mode === "web" ||
    mode === "web-release" ||
    process.env.NIMI_APP_CARRIER === "web";
  const outDir = isWebCarrier ? "build-web" : "build";

  return {
    base: command === "build" ? "./" : "/",
    css: {
      preprocessorOptions: {
        scss: {
          api: "modern-compiler",
        },
      },
    },
    define: {
      "import.meta.env.VITE_NIMI_MODE": JSON.stringify("1"),
    },
    server: {
      host: "127.0.0.1",
      port: Number(envVars.VITE_APP_PORT || 4401),
      open: false,
    },
    envDir: repoRoot,
    resolve: {
      conditions: ["excalidraw-source"],
    },
    build: {
      outDir,
      emptyOutDir: true,
      rollupOptions: {
        output: {
          assetFileNames(chunkInfo) {
            if (chunkInfo?.name?.endsWith(".woff2")) {
              const family = chunkInfo.name.split("-")[0];
              return `fonts/${family}/[name][extname]`;
            }

            return "assets/[name]-[hash][extname]";
          },
          manualChunks(id) {
            if (
              id === "\0vite/preload-helper.js" ||
              id === "\0commonjsHelpers.js"
            ) {
              return "bundler-helpers";
            }

            if (
              id.includes("packages/excalidraw/locales") &&
              id.match(/en.json|percentages.json/) === null
            ) {
              const index = id.indexOf("locales/");
              return `locales/${id.substring(index + 8)}`;
            }

            if (id.includes("@codemirror/") || id.includes("@lezer/")) {
              return "codemirror.chunk";
            }
          },
        },
      },
      sourcemap: false,
      assetsInlineLimit: 0,
    },
    plugins: [
      nimiAppVitePlugin({
        root: repoRoot,
        ...(isWebCarrier ? { env: { NIMI_APP_CARRIER: "web" } } : {}),
      }),
      react(),
      svgrPlugin(),
    ],
    publicDir: "../public",
  };
});
