import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { nimiAppVitePlugin } from "@nimiplatform/app-tools/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import svgrPlugin from "vite-plugin-svgr";

const appDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(appDir, "..");

function readRootPackageVersion(): string {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"),
    ) as { version?: unknown };
    return typeof pkg.version === "string" && pkg.version.trim()
      ? pkg.version.trim()
      : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export default defineConfig(({ command, mode }) => {
  const envVars = loadEnv(mode, repoRoot);
  const prodViteEnvVars =
    command === "build" && mode !== "production"
      ? loadEnv("production", repoRoot, "VITE_")
      : {};
  const modeViteEnvVars = loadEnv(mode, repoRoot, "VITE_");
  const isWebRelease = mode === "web-release";
  const isWebCarrier =
    mode === "web" ||
    isWebRelease ||
    process.env.NIMI_APP_CARRIER === "web";
  const outDir = isWebCarrier ? "build-web" : "build";
  const releaseVersion =
    process.env.NIMI_WEB_VERSION || readRootPackageVersion();
  const assetPrefix = isWebRelease
    ? `_releases/${releaseVersion}/assets`
    : "assets";
  const prodFallbackDefines: Record<string, string> = {};
  for (const [key, value] of Object.entries(prodViteEnvVars)) {
    if (process.env[key] === undefined && modeViteEnvVars[key] === undefined) {
      prodFallbackDefines[`import.meta.env.${key}`] = JSON.stringify(value);
    }
  }
  const pluginEnv: Record<string, string> = {};
  if (isWebCarrier) {
    pluginEnv.NIMI_APP_CARRIER = "web";
  }
  if (process.env.NIMI_WEB_ARCHIVE?.trim()) {
    pluginEnv.NIMI_WEB_ARCHIVE = path.resolve(
      repoRoot,
      process.env.NIMI_WEB_ARCHIVE.trim(),
    );
  }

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
      ...prodFallbackDefines,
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

            return `${assetPrefix}/[name]-[hash][extname]`;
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
        ...(Object.keys(pluginEnv).length > 0 ? { env: pluginEnv } : {}),
      }),
      react(),
      svgrPlugin(),
    ],
    publicDir: "../public",
  };
});
