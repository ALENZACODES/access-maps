import { isPiece, type FieldValue } from "../model/provenance.js";
import { FIELD_LIST, TRANCHES, type DataRecord, type Tranche } from "../model/records.js";

/**
 * Physical access conditions and aids.
 * Legal access, crossing type, lighting, fees, and washroom audience are context fields.
 * Names, categories, addresses, coordinates, hours, and geometry are in neither set.
 * toilets:wheelchair is stored on washroom.wheelchair.
 */
export const ACCESSIBILITY_FIELDS: Record<Tranche, readonly string[]> = {
  venue: [
    "wheelchair",
    "wheelchair_description",
    "entrance",
    "automatic_door",
    "door",
    "door_width",
    "ramp",
    "ramp_wheelchair",
    "ramp_stroller",
    "step_count",
    "incline",
    "kerb",
    "kerb_height",
    "tactile_paving",
    "handrail",
    "width",
    "surface",
    "smoothness",
    "braille",
    "hearing_loop",
    "speech_output",
    "stroller",
    "capacity_disabled",
    "elevator",
  ],
  washroom: [
    "wheelchair",
    "wheelchair_description",
    "changing_table",
    "changing_table_location",
    "adult_changing_table",
    "published_accessibility",
  ],
  path: [
    "surface",
    "smoothness",
    "incline",
    "width",
    "kerb",
    "tactile_paving",
    "wheelchair",
    "wheelchair_description",
    "step_count",
    "handrail",
    "max_slope",
    "min_width",
    "stair_count",
    "ramp",
  ],
  transit: ["wheelchair_boarding"],
};

/** Populated values that are not a physical measurement or aid. Reported on their own line. */
export const CONTEXT_FIELDS: Record<Tranche, readonly string[]> = {
  venue: ["access", "lit"],
  washroom: ["access", "fee", "changing_table_fee", "unisex", "male", "female", "locked", "supervised"],
  path: ["foot", "access", "lit", "crossing"],
  transit: [],
};

const ACCESSIBILITY_SETS: Record<Tranche, ReadonlySet<string>> = {
  venue: new Set(ACCESSIBILITY_FIELDS.venue),
  washroom: new Set(ACCESSIBILITY_FIELDS.washroom),
  path: new Set(ACCESSIBILITY_FIELDS.path),
  transit: new Set(ACCESSIBILITY_FIELDS.transit),
};

const CONTEXT_SETS: Record<Tranche, ReadonlySet<string>> = {
  venue: new Set(CONTEXT_FIELDS.venue),
  washroom: new Set(CONTEXT_FIELDS.washroom),
  path: new Set(CONTEXT_FIELDS.path),
  transit: new Set(CONTEXT_FIELDS.transit),
};

export function assertAccessibilityFieldsMatchSchema(): void {
  for (const tranche of TRANCHES) {
    const known = new Set(FIELD_LIST[tranche]);
    for (const field of [...ACCESSIBILITY_FIELDS[tranche], ...CONTEXT_FIELDS[tranche]]) {
      if (!known.has(field)) throw new Error(`${tranche}.${field} is not a schema field`);
    }
    for (const field of ACCESSIBILITY_FIELDS[tranche]) {
      if (CONTEXT_SETS[tranche].has(field)) throw new Error(`${tranche}.${field} is both an accessibility fact and a context field`);
    }
  }
}

export function isAccessibilityField(tranche: Tranche, fieldName: string): boolean {
  return ACCESSIBILITY_SETS[tranche].has(fieldName);
}

export function isContextField(tranche: Tranche, fieldName: string): boolean {
  return CONTEXT_SETS[tranche].has(fieldName);
}

export const ACCESSIBILITY_DEFINITION =
  "An accessibility fact is a piece whose field is a physical access condition or aid: wheelchair, step count, ramp, door, door width, elevator, kerb, surface, smoothness, incline, slope, changing table, tactile paving, handrail, width, hearing loop, braille, speech output, or automatic door. toilets:wheelchair is stored on the washroom wheelchair field. Legal access, crossing, lighting, fees, foot permission, and washroom audience or supervision are context fields and are counted on their own line. Names, categories, addresses, hours, operators, coordinates, and geometry are counted apart from both.";

export const CONTEXT_DEFINITION =
  "Context fields are populated values that are not a physical access measurement: access, crossing, lit, foot, fee, changing_table_fee, unisex, male, female, locked, and supervised. They are not accessibility facts and they are not names or geometry.";

export type StepFreeStatus = "yes" | "no" | "unknown";
export type EntranceStatus = "yes" | "no" | "conflict" | "unknown";
export type ClosureNotice = "closed" | "construction";

const CONSTRUCTION_NOTICE = /\b(?:under construction|construction|reconstruction)\b/i;
const CLOSURE_NOTICE = /\b(?:clos(?:ed|ure|ing)|shut down|not open|temporarily unavailable)\b/i;

/** Drop markup. Inner text stays. A value with no tags is unchanged. */
export function stripMarkup(value: string): string {
  const stripped = value
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#(?:39|x27);|&apos;/gi, "'");
  return stripped.replace(/\s+/g, " ").trim();
}

/** Closure or construction stated in a facility description. Construction wins when both appear. */
export function closureNotice(value: string): ClosureNotice | null {
  const text = stripMarkup(value);
  if (CONSTRUCTION_NOTICE.test(text)) return "construction";
  if (CLOSURE_NOTICE.test(text)) return "closed";
  return null;
}

function readText(record: DataRecord, key: string): string {
  const field = record.fields[key];
  if (!field || field.value === "UNKNOWN") return "";
  if (typeof field.value === "string" || typeof field.value === "number") return String(field.value).trim();
  return "";
}

function recordedSteps(record: DataRecord): number | null {
  for (const key of ["step_count", "stair_count", "steps"]) {
    const raw = readText(record, key);
    if (raw === "") continue;
    const value = Number(raw);
    if (Number.isFinite(value)) return value;
  }
  return null;
}

/**
 * Step-free is no when the way is stairs or a step count above zero is recorded,
 * including a staircase with no numeric count. A recorded zero is yes. Anything else stays unknown.
 */
export function stepFreeOf(record: DataRecord): StepFreeStatus {
  const kind = (readText(record, "kind") || readText(record, "highway")).toLowerCase();
  const steps = recordedSteps(record);
  if (kind === "steps" || (steps !== null && steps > 0)) return "no";
  if (readText(record, "kerb").toLowerCase() === "raised") return "no";
  if (steps === 0) return "yes";
  return "unknown";
}

function entranceSpecific(record: DataRecord): boolean {
  return readText(record, "category_group").toLowerCase() === "entrance";
}

/**
 * Canonical entrance answer. A general wheelchair=yes is not an entrance confirmation.
 * step_free=no or a recorded step count above zero overrides wheelchair=yes: the result is
 * conflict when both are present, and no otherwise. It is never yes in that case.
 */
export function entranceStatusOf(record: DataRecord): EntranceStatus {
  const stepFree = stepFreeOf(record);
  const steps = recordedSteps(record);
  const blockedBySteps = stepFree === "no" || (steps !== null && steps > 0);
  const wheelchair = readText(record, "wheelchair").toLowerCase();
  if (blockedBySteps && wheelchair === "yes") return "conflict";
  if (blockedBySteps || wheelchair === "no") return "no";
  if (entranceSpecific(record) && wheelchair === "yes" && stepFree === "yes") return "yes";
  return "unknown";
}

function yesNoValue(value: FieldValue["value"] | undefined): "yes" | "no" | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const text = String(value).trim().toLowerCase();
  if (text === "yes") return "yes";
  if (text === "no") return "no";
  return undefined;
}

/**
 * Generic changing_table and adult_changing_table stay separate.
 * changing_table=yes is never copied onto the adult field.
 */
export function changingTableProps(record: DataRecord): { changing_table?: "yes" | "no"; adult_changing_table?: "yes" | "no" } {
  const changing_table = yesNoValue(record.fields.changing_table?.value);
  const adult_changing_table = yesNoValue(record.fields.adult_changing_table?.value);
  return {
    ...(changing_table ? { changing_table } : {}),
    ...(adult_changing_table ? { adult_changing_table } : {}),
  };
}

/** Tier of an accessibility piece, including 0. Null only when the record has no piece. */
export function evidenceTier(record: DataRecord): number | null {
  const preferred = ["wheelchair", "step_count", "stair_count", "door_width", "ramp", "kerb", "incline", "surface", "changing_table", "adult_changing_table"];
  for (const key of preferred) {
    const field = record.fields[key];
    if (field && isPiece(field)) return field.tier;
  }
  for (const field of Object.values(record.fields)) {
    if (field && isPiece(field)) return field.tier;
  }
  return null;
}

/**
 * Licence and source id as stored on the record. A collapsed archive label is not a record licence,
 * and the licence text is not turned into a publisher name.
 */
export function recordIdentity(record: DataRecord): { sourceId: string; licence: string } {
  const ordered = ["lat", "lon", "geometry", "name", "wheelchair", "description"];
  const fields: FieldValue[] = [];
  for (const key of ordered) {
    const field = record.fields[key];
    if (field) fields.push(field);
  }
  for (const field of Object.values(record.fields)) if (field) fields.push(field);
  for (const field of fields) {
    const sourceId = field.source_id.trim();
    const licence = field.licence.trim();
    if (!sourceId || !licence || licence.toLowerCase() === "mixed-open") continue;
    return { sourceId, licence };
  }
  return { sourceId: "", licence: "" };
}
