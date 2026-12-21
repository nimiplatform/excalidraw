#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const outDir = process.argv[2] || "build";
const versionFile = path.join(outDir, "version.json");
const indexFile = path.join(outDir, "index.html");

const versionDate = (date) => date.toISOString().replace(".000", "");

const commitHash = () => {
  try {
    return require("child_process")
      .execSync("git rev-parse --short HEAD")
      .toString()
      .trim();
  } catch {
    return "none";
  }
};

const commitDate = (hash) => {
  try {
    const unix = require("child_process")
      .execSync(`git show -s --format=%ct ${hash}`)
      .toString()
      .trim();
    const date = new Date(parseInt(unix) * 1000);
    return versionDate(date);
  } catch {
    return versionDate(new Date());
  }
};

const getFullVersion = () => {
  const hash = commitHash();
  return `${commitDate(hash)}-${hash}`;
};

const fullVersion = getFullVersion();

const data = JSON.stringify(
  {
    version: fullVersion,
  },
  undefined,
  2,
);

fs.writeFileSync(versionFile, data);

if (fs.existsSync(indexFile)) {
  const html = fs.readFileSync(indexFile, "utf8");
  const result = html.replace(/{version}/g, fullVersion);
  fs.writeFileSync(indexFile, result, "utf8");
}
