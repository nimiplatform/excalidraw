import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();

describe("Excalidraw static HTML privacy", () => {
  it("excludes SimpleAnalytics scripts from public/404.html", () => {
    const html = readFileSync(path.join(REPO_ROOT, "public/404.html"), "utf8");
    expect(html.toLowerCase()).not.toContain("simpleanalyticscdn.com");
    expect(html.toLowerCase()).not.toContain("simpleanalytics");
  });

  it("excludes SimpleAnalytics scripts from excalidraw-app/index.html", () => {
    const html = readFileSync(
      path.join(REPO_ROOT, "excalidraw-app/index.html"),
      "utf8",
    );
    expect(html.toLowerCase()).not.toContain("simpleanalyticscdn.com");
    expect(html.toLowerCase()).not.toContain("simpleanalytics");
  });
});
