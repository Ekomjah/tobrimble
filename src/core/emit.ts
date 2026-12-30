/**
 * Deterministic brimble.toml emitter.
 *
 * Only fields that exist in Brimble's published JSON schema are ever
 * written (the schema sets `additionalProperties: false`, so an unknown
 * field would fail the user's deploy). Field order below mirrors the
 * reference docs: identity, build, deploy, resources, scale, volume,
 * env, secrets, network — then databases in the same spirit.
 */

export interface ServiceBuild {
  install?: string;
  command?: string;
  output?: string;
  dockerfile?: string;
}

export interface ServiceDeploy {
  start?: string;
  before_start?: string;
  port?: number;
  health?: string;
  auto_deploy?: boolean;
}

export interface Resources {
  cpu?: number;
  memory?: string;
  disk?: string;
}

export interface Scale {
  replicas?: number;
  min?: number;
  max?: number;
  cpu_target?: number;
  memory_target?: number;
}

export interface ServiceNetwork {
  public?: boolean;
  domains?: string[];
  maintenance?: boolean;
  headers?: { frame?: string; nosniff?: boolean; robots?: string; hsts?: boolean };
  redirects?: Record<string, { to: string; status: number }>;
}

export interface ServiceModel {
  type?: string;
  region?: string;
  repo?: string;
  branch?: string;
  root?: string;
  image?: string;
  build?: ServiceBuild;
  deploy?: ServiceDeploy;
  resources?: Resources;
  scale?: Scale;
  volume?: { path: string; size?: string };
  env?: Record<string, string>;
  secrets?: { required: string[] };
  network?: ServiceNetwork;
}

export interface DatabaseModel {
  engine?: string;
  version?: string;
  region?: string;
  cpu?: number;
  memory?: string;
  disk?: string;
  pgbouncer?: boolean;
  public?: boolean;
  allow_ips?: string[];
}

export interface BrimbleModel {
  services: Record<string, ServiceModel>;
  databases?: Record<string, DatabaseModel>;
}

/** Escape a string for a TOML basic string (`"..."`). */
function esc(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, (c) =>
      "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
    );
}

const str = (v: string) => `"${esc(v)}"`;
const num = (v: number) => String(v);
const bool = (v: boolean) => String(v);
const arr = (v: string[]) => `[${v.map(str).join(", ")}]`;

function lines(entries: [string, string][]): string[] {
  return entries.map(([k, v]) => `${k} = ${v}`);
}

function emitService(name: string, s: ServiceModel, out: string[]): void {
  out.push(`[services.${name}]`);
  const head: [string, string][] = [];
  if (s.type !== undefined) head.push(["type", str(s.type)]);
  if (s.region !== undefined) head.push(["region", str(s.region)]);
  if (s.repo !== undefined) head.push(["repo", str(s.repo)]);
  if (s.branch !== undefined) head.push(["branch", str(s.branch)]);
  if (s.root !== undefined) head.push(["root", str(s.root)]);
  if (s.image !== undefined) head.push(["image", str(s.image)]);
  out.push(...lines(head));

  const block = (suffix: string, entries: [string, string][]) => {
    if (entries.length === 0) return;
    out.push("", `[services.${name}.${suffix}]`, ...lines(entries));
  };

  if (s.build) {
    const e: [string, string][] = [];
    if (s.build.install !== undefined) e.push(["install", str(s.build.install)]);
    if (s.build.command !== undefined) e.push(["command", str(s.build.command)]);
    if (s.build.output !== undefined) e.push(["output", str(s.build.output)]);
    if (s.build.dockerfile !== undefined) e.push(["dockerfile", str(s.build.dockerfile)]);
    block("build", e);
  }

  if (s.deploy) {
    const e: [string, string][] = [];
    if (s.deploy.start !== undefined) e.push(["start", str(s.deploy.start)]);
    if (s.deploy.before_start !== undefined) e.push(["before_start", str(s.deploy.before_start)]);
    if (s.deploy.port !== undefined) e.push(["port", num(s.deploy.port)]);
    if (s.deploy.health !== undefined) e.push(["health", str(s.deploy.health)]);
    if (s.deploy.auto_deploy !== undefined) e.push(["auto_deploy", bool(s.deploy.auto_deploy)]);
    block("deploy", e);
  }

  if (s.resources) {
    const e: [string, string][] = [];
    if (s.resources.cpu !== undefined) e.push(["cpu", num(s.resources.cpu)]);
    if (s.resources.memory !== undefined) e.push(["memory", str(s.resources.memory)]);
    if (s.resources.disk !== undefined) e.push(["disk", str(s.resources.disk)]);
    block("resources", e);
  }

  if (s.scale) {
    const e: [string, string][] = [];
    if (s.scale.replicas !== undefined) e.push(["replicas", num(s.scale.replicas)]);
    if (s.scale.min !== undefined) e.push(["min", num(s.scale.min)]);
    if (s.scale.max !== undefined) e.push(["max", num(s.scale.max)]);
    if (s.scale.cpu_target !== undefined) e.push(["cpu_target", num(s.scale.cpu_target)]);
    if (s.scale.memory_target !== undefined) e.push(["memory_target", num(s.scale.memory_target)]);
    block("scale", e);
  }

  if (s.volume) {
    const e: [string, string][] = [["path", str(s.volume.path)]];
    if (s.volume.size !== undefined) e.push(["size", str(s.volume.size)]);
    block("volume", e);
  }

  if (s.env && Object.keys(s.env).length > 0) {
    out.push("", `[services.${name}.env]`);
    for (const [k, v] of Object.entries(s.env)) out.push(`${k} = ${str(v)}`);
  }

  if (s.secrets && s.secrets.required.length > 0) {
    block("secrets", [["required", arr(s.secrets.required)]]);
  }

  if (s.network) {
    const n = s.network;
    const e: [string, string][] = [];
    if (n.public !== undefined) e.push(["public", bool(n.public)]);
    if (n.maintenance !== undefined) e.push(["maintenance", bool(n.maintenance)]);
    if (n.domains !== undefined) e.push(["domains", arr(n.domains)]);
    block("network", e);
    if (n.headers && (n.headers.frame !== undefined || n.headers.nosniff !== undefined || n.headers.robots !== undefined || n.headers.hsts !== undefined)) {
      const h: [string, string][] = [];
      if (n.headers.frame !== undefined) h.push(["frame", str(n.headers.frame)]);
      if (n.headers.nosniff !== undefined) h.push(["nosniff", bool(n.headers.nosniff)]);
      if (n.headers.robots !== undefined) h.push(["robots", str(n.headers.robots)]);
      if (n.headers.hsts !== undefined) h.push(["hsts", bool(n.headers.hsts)]);
      block("network.headers", h);
    }
    if (n.redirects && Object.keys(n.redirects).length > 0) {
      out.push("", `[services.${name}.network.redirects]`);
      for (const [domain, r] of Object.entries(n.redirects)) {
        out.push(`${str(domain)} = { to = ${str(r.to)}, status = ${num(r.status)} }`);
      }
    }
  }
}

function emitDatabase(name: string, d: DatabaseModel, out: string[]): void {
  out.push(`[databases.${name}]`);
  const e: [string, string][] = [];
  if (d.engine !== undefined) e.push(["engine", str(d.engine)]);
  if (d.version !== undefined) e.push(["version", str(d.version)]);
  if (d.region !== undefined) e.push(["region", str(d.region)]);
  if (d.cpu !== undefined) e.push(["cpu", num(d.cpu)]);
  if (d.memory !== undefined) e.push(["memory", str(d.memory)]);
  if (d.disk !== undefined) e.push(["disk", str(d.disk)]);
  if (d.pgbouncer !== undefined) e.push(["pgbouncer", bool(d.pgbouncer)]);
  if (d.public !== undefined) e.push(["public", bool(d.public)]);
  if (d.allow_ips !== undefined) e.push(["allow_ips", arr(d.allow_ips)]);
  out.push(...lines(e));
}

export function emitBrimbleToml(model: BrimbleModel, sourceName: string): string {
  const out: string[] = [
    "#:schema https://brimble.io/schema/brimble.json",
    `# Generated from ${sourceName} — read WARNINGS.md before deploying.`,
    "",
  ];
  let first = true;
  const separate = () => {
    if (!first) out.push("");
    first = false;
  };
  for (const [name, svc] of Object.entries(model.services)) {
    separate();
    emitService(name, svc, out);
  }
  for (const [name, db] of Object.entries(model.databases ?? {})) {
    separate();
    emitDatabase(name, db, out);
  }
  return out.join("\n") + "\n";
}
