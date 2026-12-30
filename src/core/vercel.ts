import { validateModel } from "./schema";
import { emitBrimbleToml, type BrimbleModel, type ServiceBuild, type ServiceModel } from "./emit";
import { slugify } from "./render";
import { regionLabel, type ConvertOptions, type ConvertResult, type ReportItem } from "./types";

export interface VercelConvertOptions extends ConvertOptions {
  /** Service slug override; falls back to a "name" field, then "web". */
  serviceName?: string;
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const asStr = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const stripDotSlash = (p: string) => p.replace(/^\.\//, "");

const HANDLED = new Set([
  "$schema",
  "name",
  "framework",
  "buildCommand",
  "installCommand",
  "outputDirectory",
  "headers",
  "redirects",
  "rewrites",
  "crons",
  "functions",
  "routes",
  "images",
  "regions",
  "devCommand",
  "cleanUrls",
  "trailingSlash",
  "git",
]);

const SPECIFIC_WARN: Record<string, string> = {
  bunVersion: "Bun runtime selection has no equivalent; Brimble builds with its own detected toolchain.",
  fluid: "Fluid compute is a Vercel functions feature and is not converted.",
  functionFailoverRegions: "Function failover regions have no Brimble equivalent.",
  ignoreCommand: "ignoreCommand (skip builds by shellexit code) is not converted; use build watch paths on Brimble instead.",
  public: "\"public\" is no longer supported by Vercel itself; remove it.",
  skipMiddlewareRequestBody: "Middleware configuration is not converted; static sites have no middleware runtime on Brimble.",
  proxy: "Proxy configuration is not converted.",
  bulkRedirectsPath: "Bulk redirect files are not converted; list domain redirects under network.redirects instead.",
};

const ROBOTS_OK = new Set(["index, follow", "noindex, nofollow", "noindex, follow", "index, nofollow", "disabled"]);

export function convertVercel(text: string, opts: VercelConvertOptions): ConvertResult {
  const sourceName = opts.sourceName ?? "vercel.json";
  const report: ReportItem[] = [];
  const fail = (message: string): ConvertResult => {
    report.push({ level: "error", sourcePath: sourceName, message });
    return { toml: null, report };
  };

  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    return fail(`Could not parse ${sourceName} as JSON: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
  }
  if (!isObj(doc)) return fail(`${sourceName} must be a JSON object (a single Vercel project's vercel.json).`);

  const rawName = opts.serviceName ?? asStr(doc.name) ?? "web";
  const slug = slugify(rawName);
  if (slug !== rawName) {
    report.push({
      level: "needs-you",
      sourcePath: "name",
      message: `Renamed project "${rawName}" to "${slug}" (Brimble names must be lowercase letters, digits and hyphens, starting with a letter).`,
    });
  }

  const svc: ServiceModel = { type: "static", region: opts.region };
  const build: ServiceBuild = {};

  const framework = asStr(doc.framework);
  if (framework !== undefined) {
    report.push({
      level: "converted",
      sourcePath: "framework",
      message: `Framework preset "${framework}" is not written into brimble.toml; Brimble auto-detects the framework when the project is created from Git.`,
    });
  }

  const install = asStr(doc.installCommand);
  if (install !== undefined) build.install = install;

  const buildCommand = asStr(doc.buildCommand);
  if (buildCommand !== undefined) build.command = buildCommand;
  else {
    report.push({
      level: "needs-you",
      sourcePath: "buildCommand",
      message: "No buildCommand set; Brimble auto-detects most frameworks and pre-fills one, or set build.command yourself.",
    });
  }

  const output = asStr(doc.outputDirectory);
  if (output !== undefined) build.output = stripDotSlash(output);
  else {
    report.push({
      level: "needs-you",
      sourcePath: "outputDirectory",
      message: "No outputDirectory set, so build.output is missing. Brimble needs to know which built folder to serve (e.g. \"dist\" or \"build\").",
    });
  }
  if (Object.keys(build).length > 0) svc.build = build;

  svc.network = {};

  // ---- headers: only a small subset maps; Brimble headers are service-wide ----
  if (Array.isArray(doc.headers)) {
    const headers: NonNullable<ServiceModel["network"]>["headers"] = {};
    doc.headers.forEach((entry, i) => {
      if (!isObj(entry)) return;
      const source = asStr(entry.source) ?? "";
      const catchAll = source === "/(.*)" || source === "/*" || source === "/**" || source === "**";
      const list = Array.isArray(entry.headers) ? entry.headers : [];
      list.forEach((h, hi) => {
        if (!isObj(h)) return;
        const key = asStr(h.key) ?? "";
        const value = asStr(h.value) ?? "";
        const path = `headers[${i}].headers[${hi}]`;
        if (!catchAll) {
          report.push({
            level: "unsupported",
            sourcePath: path,
            message: `Header "${key}" is scoped to "${source}". Brimble response headers apply to the whole service, so path-scoped headers are not converted.`,
          });
          return;
        }
        const lk = key.toLowerCase();
        const lv = value.toLowerCase();
        if (lk === "x-frame-options" && (lv === "deny" || lv === "sameorigin")) {
          headers.frame = lv === "deny" ? "DENY" : "SAMEORIGIN";
          report.push({ level: "converted", sourcePath: path, message: `Header ${key} mapped to network.headers.frame.` });
        } else if (lk === "x-content-type-options" && lv === "nosniff") {
          headers.nosniff = true;
          report.push({ level: "converted", sourcePath: path, message: `Header ${key} mapped to network.headers.nosniff.` });
        } else if (lk === "x-robots-tag" && ROBOTS_OK.has(lv)) {
          headers.robots = lv;
          report.push({ level: "converted", sourcePath: path, message: `Header ${key} mapped to network.headers.robots.` });
        } else if (lk === "strict-transport-security") {
          headers.hsts = true;
          report.push({ level: "converted", sourcePath: path, message: `Header ${key} mapped to network.headers.hsts (value details are not carried over).` });
        } else {
          report.push({
            level: "unsupported",
            sourcePath: path,
            message: `Header "${key}" is not converted. Brimble static responses only expose frame, nosniff, robots and hsts controls.`,
          });
        }
      });
    });
    if (Object.keys(headers ?? {}).length > 0) svc.network!.headers = headers;
  }

  // ---- redirects: Brimble redirects are domain-level, Vercel's are path-level ----
  if (Array.isArray(doc.redirects)) {
    const redirects: NonNullable<ServiceModel["network"]>["redirects"] = {};
    doc.redirects.forEach((r, i) => {
      if (!isObj(r)) return;
      const source = asStr(r.source) ?? "";
      const destination = asStr(r.destination) ?? "";
      const path = `redirects[${i}]`;
      const domainOnly = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(source);
      const destIsUrl = /^https?:\/\//.test(destination);
      if (domainOnly && destIsUrl) {
        let status = typeof r.statusCode === "number" ? r.statusCode : r.permanent === true ? 308 : 307;
        if (![301, 302, 307, 308].includes(status)) {
          report.push({
            level: "needs-you",
            sourcePath: `${path}.statusCode`,
            message: `Redirect status ${String(r.statusCode)} is not one Brimble offers (301/302/307/308); 307 was used for ${source}.`,
          });
          status = 307;
        }
        redirects![source] = { to: destination, status };
        report.push({ level: "converted", sourcePath: path, message: `Domain redirect ${source} → ${destination} (${status}) mapped to network.redirects.` });
      } else {
        report.push({
          level: "unsupported",
          sourcePath: path,
          message: `Redirect "${source} → ${destination}" is path-based and not converted. Brimble redirects work at domain level; handle path redirects in your app or router.`,
        });
      }
    });
    if (Object.keys(redirects ?? {}).length > 0) svc.network!.redirects = redirects;
  }

  if (Array.isArray(doc.rewrites)) {
    doc.rewrites.forEach((r, i) => {
      if (!isObj(r)) return;
      report.push({
        level: "unsupported",
        sourcePath: `rewrites[${i}]`,
        message: `Rewrite "${asStr(r.source) ?? "?"} → ${asStr(r.destination) ?? "?"}" is not converted. Note: Brimble static sites already fall back to index.html for unmatched paths, which covers the common SPA rewrite.`,
      });
    });
  }

  if (Array.isArray(doc.crons)) {
    doc.crons.forEach((c, i) => {
      if (!isObj(c)) return;
      report.push({
        level: "unsupported",
        sourcePath: `crons[${i}]`,
        message: `Cron "${asStr(c.path) ?? "?"} (${asStr(c.schedule) ?? "?"})" calls an HTTP endpoint; Brimble cron runs a command on a web service instead. Set it up manually if the endpoint moves.`,
      });
    });
  }

  if (isObj(doc.functions)) {
    for (const pattern of Object.keys(doc.functions)) {
      report.push({
        level: "unsupported",
        sourcePath: `functions.${pattern}`,
        message: `Serverless function "${pattern}" is not converted. Static sites have no runtime on Brimble — if this app needs functions, deploy it as a web service (paid plan) instead.`,
      });
    }
  }

  if (Array.isArray(doc.routes)) {
    doc.routes.forEach((_r, i) => {
      report.push({
        level: "unsupported",
        sourcePath: `routes[${i}]`,
        message: "Legacy routes are not converted. Use headers/redirects above, or handle routing in the app.",
      });
    });
  }

  if (doc.images !== undefined) {
    report.push({
      level: "unsupported",
      sourcePath: "images",
      message: "Image optimization settings are not converted; static sites have no image runtime on Brimble. Optimize images at build time.",
    });
  }
  if (doc.regions !== undefined) {
    report.push({
      level: "unsupported",
      sourcePath: "regions",
      message: `Function regions are not converted. The service was placed in ${regionLabel(opts.region)}; static assets are served from the edge regardless.`,
    });
  }
  for (const f of ["devCommand", "cleanUrls", "trailingSlash"] as const) {
    if (doc[f] !== undefined) {
      report.push({
        level: "unsupported",
        sourcePath: f,
        message: `"${f}" is a Vercel serving/dev setting with no Brimble equivalent and was not converted.`,
      });
    }
  }
  if (doc.git !== undefined) {
    report.push({
      level: "unsupported",
      sourcePath: "git",
      message: "\"git\" deployment settings are not converted; connect the repository in the Brimble dashboard instead.",
    });
  }
  for (const key of Object.keys(doc)) {
    if (HANDLED.has(key)) continue;
    report.push({
      level: "unsupported",
      sourcePath: key,
      message: SPECIFIC_WARN[key] ?? `Field "${key}" is not converted in this version.`,
    });
  }

  if (svc.network && Object.keys(svc.network).length === 0) delete svc.network;

  const model: BrimbleModel = { services: { [slug]: svc } };
  if (!validateModel(model)) {
    const detail = (validateModel.errors ?? []).map((e) => `${e.instancePath} ${e.message ?? "invalid"}`).join("; ");
    report.push({ level: "error", sourcePath: sourceName, message: `Generated configuration failed Brimble's schema check and was withheld: ${detail}` });
    return { toml: null, report };
  }

  report.push({
    level: "converted",
    sourcePath: sourceName,
    message: `Project converted to [services.${slug}] (static). Deploy it on Brimble's free plan as a static site.`,
  });
  return { toml: emitBrimbleToml(model, sourceName), report };
}
