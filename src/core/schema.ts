import Ajv from "ajv";
import schema from "./brimble.schema.json";

// strict:false — Brimble's schema uses format:"uri" etc. that we accept as-is.
const ajv = new Ajv({ allErrors: true, strict: false });

export const validateModel = ajv.compile(schema as unknown as Record<string, unknown>);
