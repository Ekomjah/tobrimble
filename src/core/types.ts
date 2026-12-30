export type ReportLevel = "converted" | "needs-you" | "unsupported" | "error";

export interface ReportItem {
  level: ReportLevel;
  /** Path of the field in the source file, e.g. `services[0].envVars[2]`. */
  sourcePath: string;
  message: string;
}

export interface ConvertResult {
  /** Null when conversion was refused (fatal problems only). */
  toml: string | null;
  report: ReportItem[];
}

export interface ConvertOptions {
  region: string;
  sourceName?: string;
}

export const REGIONS = [
  { value: "afr-west", label: "Lagos (afr-west)" },
  { value: "eu-central", label: "Germany (eu-central)" },
  { value: "eu-north", label: "Finland (eu-north)" },
] as const;

export function regionLabel(value: string): string {
  return REGIONS.find((r) => r.value === value)?.label ?? value;
}
