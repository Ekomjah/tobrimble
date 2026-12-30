import { useMemo, useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, Check, Copy, Download, Lock, Upload } from "lucide-react";
import { convertRender, formatWarningsMd, REGIONS } from "./core";
import type { ConvertResult, ReportItem, ReportLevel } from "./core";
import "./App.css";

const SAMPLE = `services:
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

const Mark = () => (
  <svg className="brand-mark" viewBox="0 0 32 32" aria-hidden="true">
    <path d="M7 4h18v4.8L19.6 16l5.4 7.2V28H7v-4.8l5.4-7.2L7 8.8V4z" fill="currentColor" />
  </svg>
);



function download(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/plain" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

const GROUP_META: Record<ReportLevel, { title: string }> = {
  error: { title: "Errors — conversion refused" },
  "needs-you": { title: "Needs you" },
  unsupported: { title: "Unsupported — not converted" },
  converted: { title: "Converted" },
};

function ReportGroup({ level, items, openByDefault }: { level: ReportLevel; items: ReportItem[]; openByDefault?: boolean }) {
  if (items.length === 0) return null;
  const meta = GROUP_META[level];
  const body = (
    <ul className="report-list">
      {items.map((item, i) => (
        <li key={i}>
          <code>{item.sourcePath}</code>
          <span>{item.message}</span>
        </li>
      ))}
    </ul>
  );
  const heading = (
    <>
      {meta.title}
      <span className="count">{items.length}</span>
    </>
  );
  if (openByDefault) {
    return (
      <section className="report-group">
        <h3>{heading}</h3>
        {body}
      </section>
    );
  }
  return (
    <details className="report-group">
      <summary>
        <h3>{heading}</h3>
      </summary>
      {body}
    </details>
  );
}

export default function App() {
  const [input, setInput] = useState(SAMPLE);
  const [region, setRegion] = useState<string>("afr-west");
  const [result, setResult] = useState<ConvertResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const counts = useMemo(() => {
    if (!result) return null;
    const of = (level: ReportLevel) => result.report.filter((r) => r.level === level).length;
    return { needsYou: of("needs-you"), unsupported: of("unsupported"), converted: of("converted"), errors: of("error") };
  }, [result]);

  const lineCount = useMemo(() => (input === "" ? 0 : input.split("\n").length), [input]);

  const run = () => {
    if (input.trim() === "") return;
    setResult(convertRender(input, { region, sourceName: "render.yaml" }));
    setCopied(false);
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setInput(await file.text());
  };

  const copyToml = async () => {
    if (!result?.toml) return;
    try {
      await navigator.clipboard.writeText(result.toml);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <Mark />
            <span className="brand-name">Brimble Converter</span>
            <span className="badge">Independent tool</span>
          </div>
          <nav className="topnav" aria-label="External references">
            <a href="https://paper.brimble.io/config-as-code/reference" target="_blank" rel="noreferrer">
              Config reference <ArrowUpRight className="icon" />
            </a>
            <a href="https://brimble.io/schema/brimble.json" target="_blank" rel="noreferrer">
              JSON schema <ArrowUpRight className="icon" />
            </a>
            <a href="https://brimble.io" target="_blank" rel="noreferrer">
              brimble.io <ArrowUpRight className="icon" />
            </a>
          </nav>
        </div>
      </header>

      <main className="page">
        <section className="hero">
          <h1>
            From <span className="mono">render.yaml</span> to <span className="mono">brimble.toml</span>.
          </h1>
          <p className="lede">
            Paste a Render <code>render.yaml</code> and get a Brimble <code>brimble.toml</code> back, checked
            against Brimble's schema. The report lists what converted, what needs you, and what has no
            Brimble equivalent. Nothing is dropped silently.
          </p>
        </section>

        <div className="workspace">
          {/* ------- input ------- */}
          <section
            className={`panel input-panel${dragOver ? " drag-over" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              void onFile(e.dataTransfer.files?.[0]);
            }}
          >
            <div className="panel-head">
              <span className="panel-title mono">render.yaml</span>
              <span className="panel-actions">
                <button type="button" className="btn-ghost" onClick={() => setInput(SAMPLE)}>
                  Load sample
                </button>
                <button type="button" className="btn-ghost" onClick={() => fileRef.current?.click()}>
                  <Upload className="icon" /> Upload file
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".yaml,.yml,text/yaml,text/plain"
                  hidden
                  onChange={(e) => void onFile(e.target.files?.[0])}
                />
              </span>
            </div>
            <textarea
              aria-label="Your render.yaml"
              spellCheck={false}
              placeholder={"services:\n  - type: web\n    name: …\n\nPaste your render.yaml here, drop a file, or hit “Load sample”."}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") run();
              }}
            />
            <div className="panel-foot">
              <label className="region-picker">
                Region
                <select value={region} onChange={(e) => setRegion(e.target.value)} aria-label="Brimble region">
                  {REGIONS.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </label>
              <span className="foot-meta" title="Keyboard shortcut: Cmd/Ctrl + Enter">
                {lineCount} lines · <kbd>⌘</kbd> + Enter
              </span>
              <button type="button" className="btn-primary" disabled={input.trim() === ""} onClick={run}>
                Convert render.yaml <ArrowRight className="icon" />
              </button>
            </div>
          </section>

          {/* ------- output ------- */}
          <section className="panel output-panel" aria-live="polite">
            {!result ? (
              <>
              <div className="panel-head">
                <span className="panel-title">Output</span>
              </div>
              <div className="empty-state">
                <h2>Your brimble.toml appears here.</h2>
              </div>
              <div className="panel-foot output-foot">
                <p className="fine">
                  Static sites deploy free. Web services and databases need a paid plan. The output is checked
                  against the schema, not test-deployed.
                </p>
              </div>
              </>
            ) : (
              <>
                <div className="panel-head">
                  <span className="panel-title">Conversion report</span>
                  <span className="panel-actions">
                    {result.toml && (
                      <>
                        <button
                          type="button"
                          className="btn-ghost"
                          onClick={() => download("brimble.toml", result.toml as string)}
                        >
                          <Download className="icon" /> Download brimble.toml
                        </button>
                        <button
                          type="button"
                          className="btn-ghost"
                          onClick={() => download("WARNINGS.md", formatWarningsMd(result, "render.yaml", region))}
                        >
                          <Download className="icon" /> Download WARNINGS.md
                        </button>
                      </>
                    )}
                  </span>
                </div>

                {counts && (
                  <div className="summary">
                    {counts.needsYou > 0 && <span className="chip chip-amber">{counts.needsYou} need you</span>}
                    {counts.unsupported > 0 && (
                      <span className="chip chip-red">{counts.unsupported} unsupported</span>
                    )}
                    {counts.errors > 0 && <span className="chip chip-red">{counts.errors} error — refused</span>}
                    <span className="summary-note">{counts.converted} converted</span>
                  </div>
                )}

                <div className="report">
                  <ReportGroup level="error" items={result.report.filter((r) => r.level === "error")} openByDefault />
                  <ReportGroup level="needs-you" items={result.report.filter((r) => r.level === "needs-you")} openByDefault />
                  <ReportGroup level="unsupported" items={result.report.filter((r) => r.level === "unsupported")} openByDefault />
                  <ReportGroup level="converted" items={result.report.filter((r) => r.level === "converted")} />
                </div>

                {result.toml && (
                  <div className="toml-block">
                    <div className="toml-head">
                      <span className="mono">brimble.toml</span>
                      <button type="button" className="btn-copy" onClick={() => void copyToml()}>
                        {copied ? <Check className="icon" /> : <Copy className="icon" />} {copied ? "Copied" : "Copy"}
                      </button>
                    </div>
                    <pre className="toml">{result.toml}</pre>
                  </div>
                )}
              </>
            )}
          </section>
        </div>

        <aside className="callout">
          <Lock className="icon" />
          <p>
            <strong>Private by construction.</strong> Conversion runs in your browser. Your file is never
            uploaded. Secret-looking values (<code>sync: false</code>, generated values, hardcoded keys) are
            listed by name under <code>secrets.required</code> and their values are dropped. Set the real values
            in your Brimble dashboard.
          </p>
        </aside>
      </main>

      <footer className="footer">
        <div className="footer-inner">
          <p>
            Independent migration helper — not affiliated with Brimble or Render. Validate any generated file with{" "}
            <code>brimble config validate</code> or against{" "}
            <a href="https://brimble.io/schema/brimble.json" target="_blank" rel="noreferrer">
              the published schema
            </a>
            .
          </p>
          <p className="fine">Render input is currently supported. Docker Compose and Vercel are next.</p>
        </div>
      </footer>
    </div>
  );
}
