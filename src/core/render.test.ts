import { describe, expect, it } from "vitest";
import { parse as parseToml } from "smol-toml";
import Ajv from "ajv";
import schema from "./brimble.schema.json";
import { convertRender, formatWarningsMd } from "./render";

const ajv = new Ajv({ allErrors: true, strict: false });
const validate = ajv.compile(schema as unknown as Record<string, unknown>);

const GOLDEN_INPUT = `services:
  - type: web
    name: api
    runtime: node
    plan: 0.5c-512mb
    region: oregon
    buildCommand: npm run build
    startCommand: node dist/server.js
    healthCheckPath: /health
    envVars:
      - key: NODE_ENV
        value: production
      - key: DATABASE_URL
        fromDatabase:
          name: maindb
          property: connectionString
      - key: STRIPE_SECRET_KEY
        sync: false
databases:
  - name: maindb
    postgresMajorVersion: '16'
    plan: 0.5c-1g
    diskSizeGB: 5
    connectionPool: pgbouncer
`;

const GOLDEN_TOML = `#:schema https://brimble.io/schema/brimble.json
# Generated from render.yaml — read WARNINGS.md before deploying.

[services.api]
type = "web"
region = "afr-west"

[services.api.build]
command = "npm run build"

[services.api.deploy]
start = "node dist/server.js"
health = "/health"

[services.api.resources]
cpu = 0.5
memory = "512mb"

[services.api.env]
NODE_ENV = "production"
DATABASE_URL = "{{@maindb.PRIVATE_CONNECTION_STRING}}"

[services.api.secrets]
required = ["STRIPE_SECRET_KEY"]

[databases.maindb]
engine = "postgresql"
version = "16"
region = "afr-west"
cpu = 0.5
memory = "1gb"
disk = "10gb"
pgbouncer = true
`;

describe("convertRender golden fixture", () => {
  const result = convertRender(GOLDEN_INPUT, { region: "afr-west" });

  it("produces the expected brimble.toml exactly", () => {
    expect(result.toml).toBe(GOLDEN_TOML);
  });

  it("output parses as TOML and passes Brimble's published schema", () => {
    const parsed = parseToml(result.toml ?? "");
    expect(validate(parsed)).toBe(true);
  });

  it("reports Needs-you for region, secret and disk clamp", () => {
    const needsYou = result.report.filter((r) => r.level === "needs-you");
    expect(needsYou.map((r) => r.sourcePath)).toEqual(
      expect.arrayContaining(["region", "services[0].envVars[2].sync", "databases[0].diskSizeGB"]),
    );
    expect(result.report.filter((r) => r.level === "unsupported")).toHaveLength(0);
    expect(result.report.filter((r) => r.level === "error")).toHaveLength(0);
  });

  it("WARNINGS.md groups sections in needs-you -> unsupported -> converted order", () => {
    const md = formatWarningsMd(result, "render.yaml", "afr-west");
    expect(md.indexOf("## Needs you")).toBeLessThan(md.indexOf("## Converted"));
    expect(md).toContain("STRIPE_SECRET_KEY");
  });
});

describe("plan handling", () => {
  const wrap = (extra: string) => `services:\n  - type: web\n    name: api\n    runtime: node\n    startCommand: npm start\n${extra}`;

  it("missing plan assumes Render default 0.5 CPU / 512mb with a warning", () => {
    const r = convertRender(wrap(""), { region: "eu-central" });
    expect(r.toml).toContain('cpu = 0.5');
    expect(r.toml).toContain('memory = "512mb"');
    expect(r.report.some((x) => x.level === "needs-you" && x.message.includes("assumed Render's default"))).toBe(true);
  });

  it("free plan is clamped to Brimble minimums", () => {
    const r = convertRender(wrap("    plan: free\n"), { region: "eu-central" });
    expect(r.toml).toContain("cpu = 0.2");
    expect(r.report.some((x) => x.level === "needs-you" && x.message.includes("free plan"))).toBe(true);
  });

  it("unrecognised plan emits no resources block", () => {
    const r = convertRender(wrap("    plan: standard\n"), { region: "eu-central" });
    expect(r.toml).not.toContain("[services.api.resources]");
    expect(r.report.some((x) => x.level === "needs-you" && x.message.includes("Unrecognised"))).toBe(true);
  });

  it("oversized plan is capped with a warning", () => {
    const r = convertRender(wrap("    plan: 16c-32g\n"), { region: "eu-central" });
    expect(r.toml).toContain("cpu = 8");
    expect(r.toml).toContain('memory = "16gb"');
    expect(r.report.some((x) => x.level === "needs-you" && x.message.includes("capped"))).toBe(true);
  });
});

describe("secrets safety", () => {
  it("never copies a hardcoded secret value into toml or report", () => {
    const input = `services:
  - type: web
    name: api
    runtime: node
    plan: 1c-2g
    startCommand: npm start
    envVars:
      - key: STRIPE_SECRET_KEY
        value: sk_live_supersecretvalue123
`;
    const r = convertRender(input, { region: "afr-west" });
    expect(r.toml).not.toContain("sk_live_supersecretvalue123");
    expect(JSON.stringify(r.report)).not.toContain("sk_live_supersecretvalue123");
    expect(r.toml).toContain('required = ["STRIPE_SECRET_KEY"]');
  });

  it("db version defaults to 17 with a warning when omitted", () => {
    const input = `databases:\n  - name: maindb\n    plan: 0.5c-1g\n    diskSizeGB: 20\n`;
    const r = convertRender(input, { region: "afr-west" });
    expect(r.toml).toContain('version = "17"');
    expect(r.report.some((x) => x.level === "needs-you" && x.sourcePath.includes("postgresMajorVersion"))).toBe(true);
  });

  it("readReplicas are unsupported, not silently dropped", () => {
    const input = `databases:\n  - name: maindb\n    plan: 1c-2g\n    diskSizeGB: 20\n    readReplicas:\n      - name: replica1\n`;
    const r = convertRender(input, { region: "afr-west" });
    expect(r.report.some((x) => x.level === "unsupported" && x.sourcePath.includes("readReplicas"))).toBe(true);
    expect(r.toml).not.toBeNull();
  });
});

describe("static services and slugify", () => {
  it("maps runtime: static to a static service with output dir", () => {
    const input = `services:
  - type: web
    name: blog
    runtime: static
    buildCommand: yarn build
    staticPublishPath: ./build
`;
    const r = convertRender(input, { region: "afr-west" });
    expect(r.toml).toContain('type = "static"');
    expect(r.toml).toContain('output = "build"');
    expect(r.toml).not.toContain("resources");
    expect(validate(parseToml(r.toml ?? ""))).toBe(true);
  });

  it("slugifies names and warns about the rename", () => {
    const input = `services:\n  - type: web\n    name: Private Database\n    runtime: node\n    plan: 1c-2g\n    startCommand: npm start\n`;
    const r = convertRender(input, { region: "afr-west" });
    expect(r.toml).toContain("[services.private-database]");
    expect(r.report.some((x) => x.level === "needs-you" && x.message.includes("Renamed"))).toBe(true);
  });
});

describe("refusals", () => {
  it("refuses unparseable YAML", () => {
    const r = convertRender("services: [unclosed", { region: "afr-west" });
    expect(r.toml).toBeNull();
    expect(r.report.some((x) => x.level === "error")).toBe(true);
  });

  it("refuses files with nothing convertible", () => {
    const input = `services:\n  - type: cron\n    name: nightly\n    runtime: python\n    schedule: '0 * * * *'\n    startCommand: date\n`;
    const r = convertRender(input, { region: "afr-west" });
    expect(r.toml).toBeNull();
    expect(r.report.some((x) => x.level === "unsupported" && x.message.includes("not converted"))).toBe(true);
  });
});

describe("real-world sample: render-examples/sveltekit-static", () => {
  it("converts runtime: static with the legacy autoDeploy field", () => {
    const input = `services:
  - type: web
    name: sveltekit-static
    runtime: static
    buildCommand: npm install && npm run build
    staticPublishPath: build
    autoDeploy: false
`;
    const r = convertRender(input, { region: "afr-west" });
    expect(r.toml).toContain('type = "static"');
    expect(r.toml).toContain('command = "npm install && npm run build"');
    expect(r.toml).toContain('output = "build"');
    expect(r.toml).toContain("auto_deploy = false");
    expect(r.report.some((x) => x.level === "unsupported" && x.sourcePath.includes("autoDeploy"))).toBe(false);
    expect(r.report.some((x) => x.level === "converted" && x.sourcePath.includes("autoDeploy"))).toBe(true);
    expect(validate(parseToml(r.toml ?? ""))).toBe(true);
  });
});
