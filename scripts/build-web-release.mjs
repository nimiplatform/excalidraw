import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { packHostedWeb } from "@nimiplatform/app-tools/web/release";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const appDir = path.join(repoRoot, "excalidraw-app");
const outDir = path.join(appDir, "build-web");

const archiveEnv = process.env.NIMI_WEB_ARCHIVE?.trim() || "";
const archivePath = archiveEnv ? path.resolve(repoRoot, archiveEnv) : "";

const requireFromApp = createRequire(path.join(appDir, "package.json"));
const vitePkgPath = requireFromApp.resolve("vite/package.json");
const vitePkg = JSON.parse(readFileSync(vitePkgPath, "utf8"));
const viteBinRel =
  typeof vitePkg.bin === "string" ? vitePkg.bin : vitePkg.bin?.vite;
if (!viteBinRel) {
  throw new Error("Unable to resolve Vite CLI entry from vite/package.json.");
}
const viteEntry = path.resolve(path.dirname(vitePkgPath), viteBinRel);

// Defer archive packing until after version stamping and SPA hygiene cleanup.
const buildEnv = {
  ...process.env,
  NODE_ENV: "production",
  VITE_APP_DISABLE_SENTRY: "true",
  NIMI_APP_CARRIER: "web",
};
delete buildEnv.NIMI_WEB_ARCHIVE;

const buildResult = spawnSync(
  process.execPath,
  [viteEntry, "build", "--mode", "web-release"],
  {
    cwd: appDir,
    env: buildEnv,
    stdio: "inherit",
  },
);

if (buildResult.error) {
  throw buildResult.error;
}
if (buildResult.status !== 0) {
  process.exit(buildResult.status ?? 1);
}

// Remove upstream static files incompatible with Hosted Web SPA hosting.
for (const excludedFile of ["404.html", "service-worker.js"]) {
  const fullPath = path.join(outDir, excludedFile);
  if (existsSync(fullPath)) {
    rmSync(fullPath, { force: true });
  }
}

const versionResult = spawnSync(
  process.execPath,
  [path.join(repoRoot, "scripts", "build-version.js"), outDir],
  {
    cwd: repoRoot,
    env: buildEnv,
    stdio: "inherit",
  },
);

if (versionResult.error) {
  throw versionResult.error;
}
if (versionResult.status !== 0) {
  process.exit(versionResult.status ?? 1);
}

if (!existsSync(path.join(outDir, "index.html"))) {
  throw new Error(`Hosted Web release build missing index.html in ${outDir}`);
}
if (!existsSync(path.join(outDir, "nimi-web-bundle.json"))) {
  throw new Error(
    `Hosted Web release build missing nimi-web-bundle.json in ${outDir}`,
  );
}

if (archivePath) {
  await packHostedWeb(outDir, archivePath, { root: repoRoot });
}
