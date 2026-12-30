import { parse as parseYaml } from "yaml";
import Ajv from "ajv";
import schema from "./brimble.schema.json";
import { emitBrimbleToml, type BrimbleModel, type DatabaseModel, type Resources, type ServiceModel } from "./emit";
import { regionLabel, type ConvertOptions, type ConvertResult, type ReportItem } from "./types";

// strict:false — Brimble's schema uses format:"uri" etc. that we accept as-is.
const ajv = new Ajv({ allErrors: true, strict: false });
const validateModel = ajv.compile(schema as unknown as Record<string, unknown>);

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const asStr = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const asNum = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const stripDotSlash = (p: string) => p.replace(/^\.\//, "");

export function slugify(name: string): string {
  let s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
  if (s === "") s = "svc";
  if (/^[0-9]/.test(s)) s = `svc-${s}`;
  return s;
}

const SECRET_LIKE = /(SECRET|PASSWORD|PASSWD|TOKEN|API_?KEY|PRIVATE|CREDENTIAL)/i;

/** Parse Render-style plan ids: `1c-2g`, `0.5c-512mb`, `2c-16g`. Returns null for anything else. */
function parsePlanId(plan: string): { cpu: number; memoryMb: number } | null {
  const m = /^(\d+(?:\.\d+)?)c-(\d+)(mb|gb|g)$/.exec(plan.toLowerCase());
  if (!m) return null;
  const cpu = parseFloat(m[1]);
  const mem = parseInt(m[2], 10);
  return { cpu, memoryMb: m[3] === "mb" ? mem : mem * 1024 };
}

function fmtMemory(mb: number): string {
  return mb % 1024 === 0 ? `${mb / 1024}gb` : `${mb}mb`;
}

interface ClampResult {
  resources: Resources;
  notes: string[];
}

/** Clamp to Brimble service limits: cpu 0.2–8, memory 512mb–16gb. */
function clampResources(cpu: number, memoryMb: number): ClampResult {
  const notes: string[] = [];
  let c = cpu;
  let mem = memoryMb;
  if (c < 0.2) { notes.push(`CPU raised from ${cpu} to Brimble's minimum of 0.2.`); c = 0.2; }
  if (c > 8) { notes.push(`CPU capped from ${cpu} to Brimble's maximum of 8.`); c = 8; }
  if (mem < 512) { notes.push(`Memory raised from ${fmtMemory(memoryMb)} to Brimble's minimum of 512mb.`); mem = 512; }
  if (mem > 16 * 1024) { notes.push(`Memory capped from ${fmtMemory(memoryMb)} to Brimble's maximum of 16gb.`); mem = 16 * 1024; }
  return { resources: { cpu: c, memory: fmtMemory(mem) }, notes };
}

function webResources(plan: unknown, path: string, label: string, report: ReportItem[]): Resources | undefined {
  const planStr = asStr(plan);
  if (planStr === undefined) {
    report.push({
      level: "needs-you",
      sourcePath: path,
      message: `No plan set for ${label}; assumed Render's default (0.5 CPU / 512 MB). If you resized it in the Render dashboard, set [services.${label}.resources] yourself — Brimble compute is metered, so check the cost.`,
    });
    return { cpu: 0.5, memory: "512mb" };
  }
  if (planStr === "free") {
    report.push({
      level: "needs-you",
      sourcePath: path,
      message: `${label} used Render's free plan (0.1 CPU); raised to Brimble's minimum (0.2 CPU / 512mb). Brimble compute is metered — check pricing before deploying web services.`,
    });
    return { cpu: 0.2, memory: "512mb" };
  }
  const parsed = parsePlanId(planStr);
  if (!parsed) {
    report.push({
      level: "needs-you",
      sourcePath: path,
      message: `Unrecognised Render plan "${planStr}" for ${label}; no resources block emitted (Brimble defaults are 0.2 CPU / 512mb). Choose a size under [services.${label}.resources].`,
    });
    return undefined;
  }
  const { resources, notes } = clampResources(parsed.cpu, parsed.memoryMb);
  for (const n of notes) report.push({ level: "needs-you", sourcePath: path, message: `${label}: ${n}` });
  return resources;
}

function dbResources(plan: unknown, path: string, label: string, report: ReportItem[]): Resources | undefined {
  const planStr = asStr(plan);
  const fallback = (why: string) => {
    report.push({
      level: "needs-you",
      sourcePath: path,
      message: `${why} Using Brimble's minimum (0.2 CPU / 512mb) for database ${label}; resize under [databases.${label}] if needed.`,
    });
    return { cpu: 0.2, memory: "512mb" };
  };
  if (planStr === undefined) return fallback(`No plan set for database ${label} (Render's default is 0.1 CPU / 256 MB).`);
  if (planStr === "free") return fallback(`Database ${label} used Render's free plan (0.1 CPU / 256 MB).`);
  const parsed = parsePlanId(planStr);
  if (!parsed) {
    report.push({
      level: "needs-you",
      sourcePath: path,
      message: `Unrecognised Render plan "${planStr}" for database ${label}; no sizing emitted. Set cpu/memory under [databases.${label}].`,
    });
    return undefined;
  }
  const { resources, notes } = clampResources(parsed.cpu, parsed.memoryMb);
  for (const n of notes) report.push({ level: "needs-you", sourcePath: path, message: `Database ${label}: ${n}` });
  return resources;
}

function dbDisk(diskSizeGB: unknown, path: string, label: string, report: ReportItem[]): string | undefined {
  const gb = asNum(diskSizeGB);
  if (gb === undefined) {
    report.push({
      level: "needs-you",
      sourcePath: path,
      message: `diskSizeGB not set for database ${label}; Render's default depends on the plan. Brimble's default is 10gb (range 10–50 GB) — set [databases.${label}.disk] if you need more.`,
    });
    return undefined;
  }
  if (gb < 10) {
    report.push({ level: "needs-you", sourcePath: path, message: `Database ${label} disk raised from ${gb} GB to Brimble's minimum of 10gb.` });
    return "10gb";
  }
  if (gb > 50) {
    report.push({ level: "needs-you", sourcePath: path, message: `Database ${label} disk capped from ${gb} GB to Brimble's maximum of 50gb. Consider Brimble object storage for overflow.` });
    return "50gb";
  }
  return `${gb}gb`;
}

const UNSUPPORTED_SERVICE_FIELDS = [
  "previews",
  "buildFilter",
  "ipAllowList",
  "maxShutdownDelaySeconds",
  "initialDeployHook",
  "registryCredential",
  "renderSubdomainPolicy",
] as const;

function parseRepoUrl(url: string): string | undefined {
  const m = /^https:\/\/(github\.com|gitlab\.com|bitbucket\.org)\/(.+?)(?:\.git)?\/?$/.exec(url);
  if (!m) return undefined;
  const provider = m[1] === "github.com" ? "github" : m[1] === "gitlab.com" ? "gitlab" : "bitbucket";
  return `${provider}:${m[2]}`;
}

export function convertRender(text: string, opts: ConvertOptions): ConvertResult {
  const sourceName = opts.sourceName ?? "render.yaml";
  const report: ReportItem[] = [];
  const fail = (message: string): ConvertResult => {
    report.push({ level: "error", sourcePath: sourceName, message });
    return { toml: null, report };
  };

  let doc: unknown;
  try {
    doc = parseYaml(text);
  } catch (e) {
    return fail(`Could not parse ${sourceName} as YAML: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
  }
  if (!isObj(doc)) return fail(`${sourceName} is not a YAML mapping at the top level.`);

  const servicesRaw = Array.isArray(doc.services) ? (doc.services as unknown[]) : [];
  const databasesRaw = Array.isArray(doc.databases) ? (doc.databases as unknown[]) : [];
  if (servicesRaw.length === 0 && databasesRaw.length === 0) {
    return fail(`No services or databases found in ${sourceName}. Expected a Render Blueprint with top-level "services:" and/or "databases:" lists.`);
  }

  for (const field of ["envVarGroups", "projects", "previews"] as const) {
    if (doc[field] !== undefined) {
      report.push({
        level: "unsupported",
        sourcePath: field,
        message: `Top-level "${field}" is not converted in this version. Expand any shared environment variables into each service, or reference them later with {{shared.NAME}}.`,
      });
    }
  }

  const model: BrimbleModel = { services: {} };
  const usedSlugs = new Map<string, string>();

  const claimSlug = (rawName: string, kind: string, path: string): string | null => {
    const slug = slugify(rawName);
    if (usedSlugs.has(slug)) {
      report.push({
        level: "error",
        sourcePath: path,
        message: `Name collision: ${kind} "${rawName}" slugifies to "${slug}", already used by "${usedSlugs.get(slug)}". Rename one of them in ${sourceName} and convert again.`,
      });
      return null;
    }
    usedSlugs.set(slug, rawName);
    if (slug !== rawName) {
      report.push({
        level: "needs-you",
        sourcePath: path,
        message: `Renamed ${kind} "${rawName}" to "${slug}" (Brimble names must be lowercase letters, digits and hyphens, starting with a letter). Update any references to the old name.`,
      });
    }
    return slug;
  };

  // ---- databases first, so env references can resolve against them ----
  const dbSlugs = new Map<string, string>(); // render name -> brimble slug
  const dbModels = new Map<string, DatabaseModel>();
  databasesRaw.forEach((raw, i) => {
    const path = `databases[${i}]`;
    if (!isObj(raw)) {
      report.push({ level: "unsupported", sourcePath: path, message: "Database entry is not a mapping; skipped." });
      return;
    }
    const name = asStr(raw.name) ?? `db-${i + 1}`;
    const slug = claimSlug(name, "database", `${path}.name`);
    if (slug === null) return;
    dbSlugs.set(name, slug);

    const db: DatabaseModel = { engine: "postgresql", region: opts.region };
    const version = raw.postgresMajorVersion;
    if (version === undefined) {
      db.version = "17";
      report.push({
        level: "needs-you",
        sourcePath: `${path}.postgresMajorVersion`,
        message: `No postgresMajorVersion set for database ${slug}; assumed "17". Verify this version is offered when you create the database on Brimble.`,
      });
    } else {
      db.version = String(version);
    }

    const res = dbResources(raw.plan, `${path}.plan`, slug, report);
    if (res) { db.cpu = res.cpu; db.memory = res.memory; }

    const disk = dbDisk(raw.diskSizeGB, `${path}.diskSizeGB`, slug, report);
    if (disk) db.disk = disk;

    if (raw.connectionPool === "pgbouncer") {
      db.pgbouncer = true;
      report.push({ level: "converted", sourcePath: `${path}.connectionPool`, message: `Database ${slug}: connection pooling mapped to pgbouncer = true.` });
    }

    if (Array.isArray(raw.ipAllowList)) {
      const sources = raw.ipAllowList
        .filter(isObj)
        .map((e) => asStr(e.source))
        .filter((s): s is string => s !== undefined);
      const locked = raw.ipAllowList.length === 0;
      const specific = sources.filter((s) => s !== "0.0.0.0/0");
      if (locked) {
        db.public = false;
        report.push({ level: "converted", sourcePath: `${path}.ipAllowList`, message: `Database ${slug}: empty ipAllowList (private connections only) mapped to public = false.` });
      } else if (specific.length > 0) {
        db.allow_ips = specific;
        report.push({ level: "converted", sourcePath: `${path}.ipAllowList`, message: `Database ${slug}: ipAllowList mapped to allow_ips.` });
      }
    }

    if (Array.isArray(raw.readReplicas) && raw.readReplicas.length > 0) {
      report.push({ level: "unsupported", sourcePath: `${path}.readReplicas`, message: `Read replicas for database ${slug} are not converted. Brimble high availability is a multi-region cluster (ha.regions) set at creation on plans that include it — choose it in the dashboard instead of guessing here.` });
    }
    if (isObj(raw.highAvailability) && raw.highAvailability.enabled === true) {
      report.push({ level: "unsupported", sourcePath: `${path}.highAvailability`, message: `High availability for database ${slug} is not converted automatically. On Brimble it needs at least two regions (ha.regions) and a plan that includes it — set it up deliberately in the dashboard.` });
    }
    if (raw.storageAutoscalingEnabled === true) {
      report.push({ level: "unsupported", sourcePath: `${path}.storageAutoscalingEnabled`, message: `Storage autoscaling for database ${slug} has no Brimble equivalent (disk can grow to 50 GB, never shrink).` });
    }
    for (const f of ["databaseName", "user"] as const) {
      if (raw[f] !== undefined) {
        report.push({ level: "unsupported", sourcePath: `${path}.${f}`, message: `Database ${slug}: "${f}" is not settable in brimble.toml; Brimble generates these. Remove references to custom values if your app depends on them.` });
      }
    }

    dbModels.set(slug, db);
  });

  // ---- env var processing (shared by web and static services) ----
  const processEnv = (
    envVars: unknown,
    svcSlug: string,
    svcPath: string,
  ): { env: Record<string, string>; required: string[] } => {
    const env: Record<string, string> = {};
    const required: string[] = [];
    if (!Array.isArray(envVars)) return { env, required };

    envVars.forEach((raw, i) => {
      const path = `${svcPath}.envVars[${i}]`;
      if (!isObj(raw)) {
        report.push({ level: "unsupported", sourcePath: path, message: "Environment variable entry is not a mapping; skipped." });
        return;
      }
      if (raw.fromGroup !== undefined) {
        report.push({
          level: "unsupported",
          sourcePath: `${path}.fromGroup`,
          message: `Service ${svcSlug}: envVarGroup "${String(raw.fromGroup)}" is not expanded automatically. Copy its variables into this service (secrets belong in the Brimble dashboard, listed under secrets.required).`,
        });
        return;
      }
      const key = asStr(raw.key);
      if (!key) {
        report.push({ level: "unsupported", sourcePath: path, message: `Service ${svcSlug}: envVars entry without a "key" was skipped.` });
        return;
      }
      if (raw.generateValue === true) {
        required.push(key);
        report.push({ level: "needs-you", sourcePath: `${path}.generateValue`, message: `Service ${svcSlug}: "${key}" was generated by Render, so no value exists to convert. It is listed under secrets.required — set your own value in the Brimble dashboard.` });
        return;
      }
      if (raw.sync === false) {
        required.push(key);
        report.push({ level: "needs-you", sourcePath: `${path}.sync`, message: `Service ${svcSlug}: "${key}" is sync:false on Render (value kept in the Render dashboard). It is listed under secrets.required — set it in the Brimble dashboard before deploying.` });
        return;
      }
      if (isObj(raw.fromDatabase)) {
        const dbName = asStr(raw.fromDatabase.name) ?? "";
        const property = asStr(raw.fromDatabase.property) ?? "connectionString";
        const propMap: Record<string, string> = {
          connectionString: "PRIVATE_CONNECTION_STRING",
          internalConnectionString: "PRIVATE_CONNECTION_STRING",
          host: "PRIVATE_SERVICE_HOST",
        };
        const mapped = propMap[property];
        if (!mapped) {
          report.push({ level: "unsupported", sourcePath: `${path}.fromDatabase.property`, message: `Service ${svcSlug}: database property "${property}" has no mapped Brimble variable for "${key}". Available: connection strings and PRIVATE_SERVICE_HOST.` });
          return;
        }
        const dbSlug = dbSlugs.get(dbName) ?? slugify(dbName);
        env[key] = `{{@${dbSlug}.${mapped}}}`;
        report.push({ level: "converted", sourcePath: `${path}.fromDatabase`, message: `Service ${svcSlug}: "${key}" references database ${dbSlug} (${mapped}); this also links the database to the service.` });
        if (!dbSlugs.has(dbName)) {
          report.push({ level: "needs-you", sourcePath: `${path}.fromDatabase.name`, message: `Service ${svcSlug}: "${key}" references database "${dbName}", which is not defined in this file. Create it on Brimble or add it to the conversion.` });
        }
        return;
      }
      if (isObj(raw.fromService)) {
        const targetName = asStr(raw.fromService.name) ?? "";
        const varKey = asStr(raw.fromService.envVarKey);
        if (!varKey) {
          report.push({ level: "unsupported", sourcePath: `${path}.fromService.envVarKey`, message: `Service ${svcSlug}: fromService entry for "${key}" has no envVarKey; skipped.` });
          return;
        }
        env[key] = `{{@${slugify(targetName)}.${varKey}}}`;
        report.push({ level: "converted", sourcePath: `${path}.fromService`, message: `Service ${svcSlug}: "${key}" references ${varKey} from service ${slugify(targetName)}.` });
        return;
      }
      if (raw.value !== undefined) {
        const value = typeof raw.value === "string" ? raw.value : String(raw.value);
        if (SECRET_LIKE.test(key)) {
          required.push(key);
          report.push({ level: "needs-you", sourcePath: `${path}.value`, message: `Service ${svcSlug}: "${key}" looks like a secret, so its value was dropped and the name listed under secrets.required. Set it in the Brimble dashboard — never commit secret values to brimble.toml.` });
          return;
        }
        env[key] = value;
        return;
      }
      report.push({ level: "unsupported", sourcePath: path, message: `Service ${svcSlug}: env var "${key}" has no value, sync, generateValue or reference; skipped.` });
    });

    return { env, required };
  };

  // ---- services ----
  const renderRegions = new Set<string>();
  servicesRaw.forEach((raw, i) => {
    const path = `services[${i}]`;
    if (!isObj(raw)) {
      report.push({ level: "unsupported", sourcePath: path, message: "Service entry is not a mapping; skipped." });
      return;
    }
    const svcRegion = asStr(raw.region);
    if (svcRegion) renderRegions.add(svcRegion);

    const name = asStr(raw.name) ?? `svc-${i + 1}`;
    const type = asStr(raw.type) ?? "web";
    const runtime = asStr(raw.runtime);

    if (type !== "web") {
      const hints: Record<string, string> = {
        worker: "Workers are not converted in this version yet — create a worker service on Brimble manually (same build/start commands).",
        cron: "Cron jobs are not converted yet. On Brimble, cron schedules live on a web service (services.<name>.cron) — set one up deliberately.",
        keyvalue: "Redis/Key Value is not converted yet. Brimble offers Redis as a managed database engine.",
        pserv: "Private services are not converted yet. The closest Brimble shape is a web service with network.public = false.",
        workflow: "Render Workflows have no Brimble equivalent and are not converted.",
      };
      report.push({
        level: "unsupported",
        sourcePath: `${path}.type`,
        message: `Service "${name}" (type "${type}", schedule/name kept here for your notes) was not converted. ${hints[type] ?? "This service type is not supported in this version."}`,
      });
      return;
    }

    const slug = claimSlug(name, "service", `${path}.name`);
    if (slug === null) return;

    const isStatic = runtime === "static";
    const svc: ServiceModel = { type: isStatic ? "static" : "web", region: opts.region };
    model.services[slug] = svc;

    const applyAutoDeploy = () => {
      const trigger = asStr(raw.autoDeployTrigger);
      if (trigger !== undefined) {
        if (trigger === "off") (svc.deploy ??= {}).auto_deploy = false;
        else if (trigger === "checksPass") {
          report.push({ level: "needs-you", sourcePath: `${path}.autoDeployTrigger`, message: `Service ${slug}: Render deploys only after CI checks pass; Brimble has no equivalent setting, so auto_deploy stays on (the default). Gate merges on the branch if you need the same guarantee.` });
        }
        return;
      }
      if (typeof raw.autoDeploy === "boolean") {
        (svc.deploy ??= {}).auto_deploy = raw.autoDeploy;
        report.push({ level: "converted", sourcePath: `${path}.autoDeploy`, message: `Service ${slug}: autoDeploy (Render's older field name) mapped to deploy.auto_deploy = ${raw.autoDeploy}.` });
      }
    };

    const rootDir = asStr(raw.rootDir);
    if (rootDir) svc.root = stripDotSlash(rootDir);

    const repoUrl = asStr(raw.repo);
    if (repoUrl) {
      const repo = parseRepoUrl(repoUrl);
      if (repo) {
        svc.repo = repo;
        const branch = asStr(raw.branch);
        if (branch) svc.branch = branch;
        report.push({ level: "converted", sourcePath: `${path}.repo`, message: `Service ${slug}: repository mapped to repo = "${repo}".` });
      } else {
        report.push({ level: "needs-you", sourcePath: `${path}.repo`, message: `Service ${slug}: could not map repository URL to Brimble's provider:owner/name format. Add services.${slug}.repo manually.` });
      }
    }

    svc.build = {};
    const buildCommand = asStr(raw.buildCommand);
    if (buildCommand) svc.build.command = buildCommand;
    else report.push({ level: "needs-you", sourcePath: `${path}.buildCommand`, message: `Service ${slug}: no buildCommand set on Render and none emitted. Brimble auto-detects most frameworks, or set build.command yourself.` });

    svc.deploy = {};
    if (!isStatic) {
      const dockerCmd = asStr(raw.dockerCommand);
      const start = dockerCmd ?? asStr(raw.startCommand);
      if (start) svc.deploy.start = start;
      else report.push({ level: "needs-you", sourcePath: `${path}.startCommand`, message: `Service ${slug}: no start command found. Brimble will use your framework/Dockerfile default, or set deploy.start yourself. Web services must listen on $PORT.` });

      if (runtime === "docker") {
        const df = asStr(raw.dockerfilePath);
        if (df) svc.build.dockerfile = stripDotSlash(df);
        if (raw.dockerContext) {
          report.push({ level: "unsupported", sourcePath: `${path}.dockerContext`, message: `Service ${slug}: dockerContext is not emitted; Brimble builds from the service root. Check the Dockerfile path still works from the root.` });
        }
      }
      if (runtime === "image") {
        const img = isObj(raw.image) ? asStr(raw.image.url) : undefined;
        if (img) {
          delete svc.build.command;
          svc.image = img;
          report.push({ level: "converted", sourcePath: `${path}.image`, message: `Service ${slug}: prebuilt image mapped to services.${slug}.image. Note: image services require a plan that includes them.` });
        } else {
          report.push({ level: "needs-you", sourcePath: `${path}.image`, message: `Service ${slug}: runtime is "image" but no image.url was found; add image = "..." yourself.` });
        }
      }

      const preDeploy = asStr(raw.preDeployCommand);
      if (preDeploy) {
        svc.deploy.before_start = preDeploy;
        report.push({ level: "converted", sourcePath: `${path}.preDeployCommand`, message: `Service ${slug}: preDeployCommand mapped to deploy.before_start.` });
      }
      const health = asStr(raw.healthCheckPath);
      if (health) svc.deploy.health = health;

      applyAutoDeploy();
      if (Object.keys(svc.deploy).length === 0) delete svc.deploy;
    } else {
      // static
      const publish = asStr(raw.staticPublishPath);
      if (publish) svc.build.output = stripDotSlash(publish);
      else report.push({ level: "needs-you", sourcePath: `${path}.staticPublishPath`, message: `Static service ${slug}: no staticPublishPath set, so build.output is missing. Brimble needs the output directory of your build.` });
      applyAutoDeploy();
      if (svc.deploy && Object.keys(svc.deploy).length === 0) delete svc.deploy;
    }

    if (raw.runtime && !["static", "docker", "image", "node", "python", "ruby", "go", "elixir", "rust"].includes(raw.runtime as string)) {
      report.push({ level: "unsupported", sourcePath: `${path}.runtime`, message: `Service ${slug}: runtime "${String(raw.runtime)}" is not recognised here; commands were still carried over.` });
    }

    if (isObj(raw.scaling)) {
      const sc = raw.scaling;
      const scale: ServiceModel["scale"] = {};
      const min = asNum(sc.minInstances);
      const max = asNum(sc.maxInstances);
      if (min !== undefined) scale.min = min;
      if (max !== undefined) scale.max = max;
      const cpuT = asNum(sc.targetCPUPercent);
      const memT = asNum(sc.targetMemoryPercent);
      if (cpuT !== undefined) scale.cpu_target = cpuT;
      if (memT !== undefined) scale.memory_target = memT;
      if (Object.keys(scale).length > 0) {
        svc.scale = scale;
        report.push({ level: "converted", sourcePath: `${path}.scaling`, message: `Service ${slug}: autoscaling mapped to scale bounds. Autoscaling needs a plan that includes it.` });
      }
    } else {
      const instances = asNum(raw.numInstances);
      if (instances !== undefined && instances > 1) {
        svc.scale = { replicas: Math.floor(instances) };
        report.push({ level: "converted", sourcePath: `${path}.numInstances`, message: `Service ${slug}: numInstances mapped to scale.replicas.` });
      }
    }

    if (isObj(raw.disk)) {
      const mountPath = asStr(raw.disk.mountPath);
      if (mountPath) {
        const sizeGB = asNum(raw.disk.sizeGB) ?? 10;
        svc.volume = { path: mountPath, size: `${sizeGB}gb` };
        report.push({ level: "needs-you", sourcePath: `${path}.disk`, message: `Service ${slug}: persistent disk mapped to services.${slug}.volume. Volumes need a plan that includes them, and adding one needs approval on deploy.` });
      }
    }

    const { env, required } = processEnv(raw.envVars, slug, path);
    if (Object.keys(env).length > 0) svc.env = env;
    if (required.length > 0) svc.secrets = { required };

    svc.network = {};
    if (Array.isArray(raw.domains) && raw.domains.length > 0) {
      svc.network.domains = raw.domains.filter((d): d is string => typeof d === "string");
      report.push({ level: "needs-you", sourcePath: `${path}.domains`, message: `Service ${slug}: custom domains listed under network.domains. Attaching a new domain needs approval on deploy and may need a paid plan.` });
    }
    if (isObj(raw.maintenanceMode) && raw.maintenanceMode.enabled === true) {
      svc.network.maintenance = true;
      if (asStr(raw.maintenanceMode.uri)) {
        report.push({ level: "unsupported", sourcePath: `${path}.maintenanceMode.uri`, message: `Service ${slug}: custom maintenance page URL is not converted; Brimble shows its own maintenance page.` });
      }
    }
    if (Object.keys(svc.network).length === 0) delete svc.network;

    if (isStatic && Array.isArray(raw.headers)) {
      const headers: NonNullable<ServiceModel["network"]>["headers"] = {};
      raw.headers.forEach((h, hi) => {
        if (!isObj(h)) return;
        const hName = (asStr(h.name) ?? "").toLowerCase();
        const hVal = (asStr(h.value) ?? "").toLowerCase();
        if (hName === "x-frame-options" && (hVal === "deny" || hVal === "sameorigin")) {
          headers.frame = hVal === "deny" ? "DENY" : "SAMEORIGIN";
          report.push({ level: "converted", sourcePath: `${path}.headers[${hi}]`, message: `Static service ${slug}: X-Frame-Options mapped to network.headers.frame.` });
        } else if (hName === "x-content-type-options" && hVal === "nosniff") {
          headers.nosniff = true;
          report.push({ level: "converted", sourcePath: `${path}.headers[${hi}]`, message: `Static service ${slug}: X-Content-Type-Options mapped to network.headers.nosniff.` });
        } else {
          report.push({ level: "unsupported", sourcePath: `${path}.headers[${hi}]`, message: `Static service ${slug}: header "${asStr(h.name) ?? "?"}" is not converted. Brimble static responses only expose frame/nosniff/robots/hsts controls.` });
        }
      });
      if (Object.keys(headers).length > 0) {
        svc.network = { ...(svc.network ?? {}), headers };
      }
    }
    if (isStatic && Array.isArray(raw.routes)) {
      raw.routes.forEach((r, ri) => {
        if (!isObj(r)) return;
        report.push({
          level: "unsupported",
          sourcePath: `${path}.routes[${ri}]`,
          message: `Static service ${slug}: ${asStr(r.type) ?? "route"} route "${asStr(r.source) ?? "?"} → ${asStr(r.destination) ?? "?"}" is path-based and has no Brimble equivalent (redirects are domain-based; SPA fallback to index.html is automatic). Handle it in your app or router.`,
        });
      });
    }

    for (const f of UNSUPPORTED_SERVICE_FIELDS) {
      if (raw[f] !== undefined) {
        report.push({ level: "unsupported", sourcePath: `${path}.${f}`, message: `Service ${slug}: "${f}" has no Brimble equivalent and was not converted.` });
      }
    }

    if (!isStatic && runtime !== "image") {
      const res = webResources(raw.plan, `${path}.plan`, slug, report);
      if (res) svc.resources = res;
    } else if (runtime === "image") {
      const res = webResources(raw.plan, `${path}.plan`, slug, report);
      if (res) svc.resources = res;
    }

    report.push({
      level: "converted",
      sourcePath: path,
      message: `Service "${name}" converted to [services.${slug}] (${svc.type}).`,
    });
  });

  if (dbModels.size > 0) model.databases = Object.fromEntries(dbModels);

  // Region note (once, aggregated).
  databasesRaw.forEach((raw) => {
    if (isObj(raw)) {
      const r = asStr(raw.region);
      if (r) renderRegions.add(r);
    }
  });
  if (renderRegions.size > 0) {
    report.push({
      level: "needs-you",
      sourcePath: "region",
      message: `Render region(s) ${[...renderRegions].join(", ")} don't exist on Brimble and were not mapped name-by-name. Everything was placed in ${regionLabel(opts.region)} — change it in the picker if you need another region. Databases share their service's region.`,
    });
  }

  if (Object.keys(model.services).length === 0 && dbModels.size === 0) {
    report.push({ level: "error", sourcePath: sourceName, message: "Nothing convertible was found (no web/static services or Postgres databases). Refusing to emit an empty brimble.toml." });
    return { toml: null, report };
  }
  if (report.some((r) => r.level === "error")) {
    return { toml: null, report };
  }

  // Internal safety net: never hand back a toml their own schema rejects.
  if (!validateModel(model)) {
    const detail = (validateModel.errors ?? []).map((e) => `${e.instancePath} ${e.message ?? "invalid"}`).join("; ");
    report.push({ level: "error", sourcePath: sourceName, message: `Generated configuration failed Brimble's schema check and was withheld: ${detail}` });
    return { toml: null, report };
  }

  return { toml: emitBrimbleToml(model, sourceName), report };
}

export function formatWarningsMd(result: ConvertResult, sourceName: string, region: string): string {
  const titles: Record<string, string> = {
    error: "Errors — conversion refused",
    "needs-you": "Needs you",
    unsupported: "Unsupported (not converted)",
    converted: "Converted",
  };
  const order: ReportItem["level"][] = ["error", "needs-you", "unsupported", "converted"];
  const counts = order.map((l) => `${result.report.filter((r) => r.level === l).length} ${titles[l].toLowerCase()}`).join(" · ");
  const out: string[] = [
    `# Conversion report for ${sourceName}`,
    "",
    `Region used: \`${region}\`. ${counts}.`,
    "",
    "Read this before deploying. Environment variable **values** are never listed here — only names.",
    "",
  ];
  for (const level of order) {
    const items = result.report.filter((r) => r.level === level);
    if (items.length === 0) continue;
    out.push(`## ${titles[level]}`, "");
    for (const item of items) out.push(`- \`${item.sourcePath}\` — ${item.message}`);
    out.push("");
  }
  out.push("## Before you deploy", "", "- Validate with `brimble config validate` (install the Brimble CLI) or check the file against https://brimble.io/schema/brimble.json.", "- Variables under `secrets.required` must be set in your Brimble dashboard first; deploys block until they exist.", "- New services, databases and domains in the file wait for your approval in the Brimble dashboard on first deploy.", "");
  return out.join("\n");
}
