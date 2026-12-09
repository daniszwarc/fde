// Strict, table-driven input validation. One field spec drives both the validator and the JSON Schema shown to
// clients, so they cannot disagree. Error messages name the PARAMETER and the RULE. They never echo a supplied value
// or a supplied key.

export type Field =
  | { kind: "enum"; values: readonly string[]; description: string }
  | { kind: "string"; min: number; max: number; pattern: RegExp; description: string }
  | { kind: "int"; min: number; max: number; description: string }
  | { kind: "bool"; description: string };

export type Spec = Record<string, Field>;
export type Parsed = Record<string, string | number | boolean>;
export type Validation = { ok: true; value: Parsed } | { ok: false; message: string };

const bad = (message: string): Validation => ({ ok: false, message });

function describe(name: string, f: Field): string {
  switch (f.kind) {
    case "enum":
      return `'${name}' must be one of: ${f.values.join(", ")}.`;
    case "string":
      return `'${name}' must be ${f.min} to ${f.max} characters using only letters, digits, spaces and basic punctuation.`;
    case "int":
      return `'${name}' must be an integer from ${f.min} to ${f.max}.`;
    case "bool":
      return `'${name}' must be true or false.`;
  }
}

export function validate(spec: Spec, input: unknown): Validation {
  if (input === undefined || input === null) input = {};
  if (typeof input !== "object" || Array.isArray(input)) return bad("Arguments must be a JSON object.");
  const obj = input as Record<string, unknown>;
  const out: Parsed = {};
  for (const key of Object.keys(obj)) {
    if (!Object.hasOwn(spec, key)) return bad(`Unknown argument. Allowed arguments: ${Object.keys(spec).join(", ") || "none"}.`);
  }
  for (const [name, f] of Object.entries(spec)) {
    if (!Object.hasOwn(obj, name) || obj[name] === undefined) continue;
    const v = obj[name];
    switch (f.kind) {
      case "enum":
        if (typeof v !== "string" || !f.values.includes(v)) return bad(`Invalid argument: ${describe(name, f)}`);
        out[name] = v;
        break;
      case "string": {
        if (typeof v !== "string") return bad(`Invalid argument: ${describe(name, f)}`);
        const s = v.normalize("NFC").trim();
        if (s.length < f.min || s.length > f.max || !f.pattern.test(s)) return bad(`Invalid argument: ${describe(name, f)}`);
        out[name] = s;
        break;
      }
      case "int":
        if (typeof v !== "number" || !Number.isInteger(v) || v < f.min || v > f.max) return bad(`Invalid argument: ${describe(name, f)}`);
        out[name] = v;
        break;
      case "bool":
        if (typeof v !== "boolean") return bad(`Invalid argument: ${describe(name, f)}`);
        out[name] = v;
        break;
    }
  }
  return { ok: true, value: out };
}

/** The JSON Schema (2020-12) clients see in tools/list. */
export function toJsonSchema(spec: Spec): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const [name, f] of Object.entries(spec)) {
    switch (f.kind) {
      case "enum":
        properties[name] = { type: "string", enum: [...f.values], description: f.description };
        break;
      case "string":
        properties[name] = { type: "string", minLength: f.min, maxLength: f.max, description: f.description };
        break;
      case "int":
        properties[name] = { type: "integer", minimum: f.min, maximum: f.max, description: f.description };
        break;
      case "bool":
        properties[name] = { type: "boolean", description: f.description };
        break;
    }
  }
  return { type: "object", properties, additionalProperties: false };
}
