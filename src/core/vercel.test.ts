import { describe, expect, it } from "vitest";
import { parse as parseToml } from "smol-toml";
import { validateModel } from "./schema";
import { convertVercel } from "./vercel";

const GOLDEN = `{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "framework": "vite",
  "buildCommand": "npm run build",
  "outputDirectory": "dist",
  "headers": [
    {
      "source": "/(.*)",
      "headers": [{ "key": "X-Frame-Options", "value": "DENY" }]
    }
  ],
  "redirects": [{ "source": "/old", "destination": "/new" }]
}
`;

const GOLDEN_TOML = `#:schema https://brimble.io/schema/brimble.json
# Generated from vercel.json — read WARNINGS.md before deploying.

[services.web]
type = "static"
region = "afr-west"

[services.web.build]
command = "npm run build"
output = "dist"

[services.web.network.headers]
frame = "DENY"
`;

describe("convertVercel golden fixture (Vite static)", () => {
  const result = convertVercel(GOLDEN, { region: "afr-west", sourceName: "vercel.json" });

  it("produces the expected brimble.toml exactly", () => {
    expect(result.toml).toBe(GOLDEN_TOML);
  });

  it("output parses as TOML and passes Brimble's published schema", () => {
    expect(validateModel(parseToml(result.toml ?? ""))).toBe(true);
  });

  it("path redirect is unsupported, framework is a converted note", () => {
    expect(result.report.some((r) => r.level === "unsupported" && r.sourcePath === "redirects[0]")).toBe(true);
    expect(result.report.some((r) => r.level === "converted" && r.sourcePath === "framework")).toBe(true);
    expect(result.report.filter((r) => r.level === "error")).toHaveLength(0);
  });
});

describe("convertVercel warnings", () => {
  it("functions stay loud: unsupported entry, still emits static", () => {
    const input = JSON.stringify({
      buildCommand: "npm run build",
      outputDirectory: "dist",
      functions: { "api/hello.ts": { runtime: "edge" } },
      crons: [{ path: "/api/cleanup", schedule: "0 0 * * *" }],
    });
    const r = convertVercel(input, { region: "eu-central" });
    expect(r.toml).toContain('type = "static"');
    expect(r.report.some((x) => x.level === "unsupported" && x.sourcePath === "functions.api/hello.ts")).toBe(true);
    expect(r.report.some((x) => x.level === "unsupported" && x.sourcePath === "crons[0]")).toBe(true);
  });

  it("maps a domain redirect to network.redirects", () => {
    const input = JSON.stringify({
      buildCommand: "npm run build",
      outputDirectory: "dist",
      redirects: [{ source: "www.example.com", destination: "https://example.com", permanent: true }],
    });
    const r = convertVercel(input, { region: "afr-west" });
    expect(r.toml).toContain('[services.web.network.redirects]');
    expect(r.toml).toContain('"www.example.com" = { to = "https://example.com", status = 308 }');
    expect(validateModel(parseToml(r.toml ?? ""))).toBe(true);
  });

  it("missing outputDirectory is a Needs-you warning", () => {
    const r = convertVercel(JSON.stringify({ buildCommand: "npm run build" }), { region: "afr-west" });
    expect(r.report.some((x) => x.level === "needs-you" && x.sourcePath === "outputDirectory")).toBe(true);
    expect(validateModel(parseToml(r.toml ?? ""))).toBe(true);
  });

  it("custom service name is slugified with a rename warning", () => {
    const input = JSON.stringify({ name: "My App", buildCommand: "x", outputDirectory: "dist" });
    const r = convertVercel(input, { region: "afr-west" });
    expect(r.toml).toContain("[services.my-app]");
    expect(r.report.some((x) => x.level === "needs-you" && x.message.includes("Renamed"))).toBe(true);
  });

  it("refuses invalid JSON", () => {
    const r = convertVercel("{not json", { region: "afr-west" });
    expect(r.toml).toBeNull();
    expect(r.report.some((x) => x.level === "error")).toBe(true);
  });
});
