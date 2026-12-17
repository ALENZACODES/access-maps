import { distance, geometry, gradePercent, text, widthMm, type Point } from "./geometry.js";
import type { PackRecord, PackSourceEntry } from "./pack-types.js";

export type PrototypeLabel = "SEEDED-OPEN-DATA" | "PROTOTYPE-UNVERIFIED";

export function prototypeLabel(tier: number | null): PrototypeLabel {
  return tier === 0 ? "SEEDED-OPEN-DATA" : "PROTOTYPE-UNVERIFIED";
}

export interface Evidence {
  recordId: string;
  field: string;
  sourceId: string;
  sourceName: string;
  licence: string;
  retrievedAt: string;
  tier: number | null;
  prototype_label: PrototypeLabel;
  attribution?: string;
}
export interface RollProfile { stepFreeRequired: boolean; maxGradePercent?: number | null; widthMm?: number | null }
export interface RollRoute {
  status: "step-free" | "unknown" | "not-step-free";
  distanceMetres: number;
  path: Point[];
  recordIds: string[];
  unknownSurfaceCount: number;
  unknownAccessCount: number;
  /** Straight-line metres from each requested end to the nearest mapped node, within the 50 m snap. */
  endpointGapMetres: { origin: number; destination: number };
  /** Present when an endpoint snap is not on the mapped path. A gap is not a confirmed step-free span. */
  notes: string[];
  evidence: Evidence[];
}
interface Edge {
  to: string;
  metres: number;
  record: PackRecord;
  unknownSurface: boolean;
  unknownAccess: boolean;
  cost: number;
}
function node(point: Point): string { return `${point.lat.toFixed(6)},${point.lon.toFixed(6)}`; }
function evidenceFor(record: PackRecord, sources: PackSourceEntry[]): Evidence[] {
  const sourceMap = new Map(sources.map((source) => [source.sourceId, source]));
  return Object.entries(record.fields).filter(([, field]) => field !== undefined).map(([fieldName, field]) => {
    const entry = sourceMap.get(field!.source_id);
    const tier = field!.tier ?? null;
    return {
      recordId: record.id, field: fieldName, sourceId: field!.source_id,
      sourceName: entry?.name ?? field!.source_id, licence: field!.licence,
      retrievedAt: field!.retrieved_at, tier,
      prototype_label: prototypeLabel(tier),
      ...(field!.licence.toLowerCase().includes("odbl") ? { attribution: "© OpenStreetMap contributors, ODbL" } : {}),
    };
  });
}
const ENDPOINT_GAP_NOTE_METRES = 0.5;

function gapNote(end: "start" | "destination", metres: number): string {
  return `Unverified endpoint gap of ${metres.toFixed(1)} m at the ${end}. This span is not a confirmed step-free connection.`;
}

/**
 * Path records store the highway value on `kind` (for example kind=steps). Older rows may
 * still carry `highway`. A staircase is blocked even when no numeric step count was recorded.
 * foot=no, wheelchair=no, and access=private are never routed and are not treated as unknown access.
 */
function access(record: PackRecord, profile: RollProfile): { blocked: boolean; unknownSurface: boolean; unknownAccess: boolean } {
  const steps = text(record, "steps") ?? text(record, "step_count") ?? text(record, "stair_count");
  const kind = text(record, "kind")?.toLowerCase();
  const highway = (text(record, "highway") ?? kind)?.toLowerCase();
  const foot = text(record, "foot")?.toLowerCase();
  const wheelchair = text(record, "wheelchair")?.toLowerCase();
  const legal = text(record, "access")?.toLowerCase();
  const kerb = text(record, "kerb")?.toLowerCase();
  const incline = gradePercent(text(record, "incline") ?? text(record, "max_slope"));
  const width = widthMm(text(record, "width") ?? text(record, "min_width"));
  const stepCount = steps !== undefined && Number.isFinite(Number(steps)) ? Number(steps) : undefined;
  const stairs = highway === "steps" || kind === "steps" || (stepCount !== undefined && stepCount > 0);
  const prohibited = highway === "steps" || kind === "steps" || foot === "no" || wheelchair === "no" || legal === "private";
  const blocked = prohibited ||
    (profile.stepFreeRequired && (stairs || kerb === "raised")) ||
    (profile.maxGradePercent != null && incline !== null && Math.abs(incline) > profile.maxGradePercent) ||
    (profile.widthMm != null && width !== null && width < profile.widthMm);
  return {
    blocked,
    unknownSurface: text(record, "surface") === undefined,
    unknownAccess: !prohibited && (
      (profile.stepFreeRequired && stepCount === undefined && highway === undefined && kind === undefined) ||
      (profile.stepFreeRequired && kerb === undefined) ||
      (profile.maxGradePercent != null && incline === null) ||
      (profile.widthMm != null && width === null)
    ),
  };
}
/** Local A*: edges only exist where source geometry joins; never draw a fictional connector. */
export function routeRolling(
  paths: PackRecord[], origin: Point, destination: Point, profile: RollProfile,
  sources: PackSourceEntry[] = [],
): RollRoute | null {
  if (distance(origin, destination) > 3000) return null;
  const graph = new Map<string, Edge[]>();
  const points = new Map<string, Point>();
  const append = (from: string, edge: Edge) => graph.set(from, [...(graph.get(from) ?? []), edge]);
  for (const record of paths) {
    const line = geometry(record);
    if (!line) continue;
    const flags = access(record, profile);
    if (flags.blocked) continue;
    for (let i = 1; i < line.length; i++) {
      const first = line[i - 1]; const second = line[i];
      if (!first || !second) continue;
      const a = node(first); const b = node(second);
      points.set(a, first); points.set(b, second);
      const metres = distance(first, second);
      if (metres <= 0 || metres > 3000) continue;
      const edge: Edge = { to: b, metres, record, unknownSurface: flags.unknownSurface,
        unknownAccess: flags.unknownAccess, cost: metres * (1 + (flags.unknownSurface ? 0.15 : 0) + (flags.unknownAccess ? 0.25 : 0)) };
      append(a, edge); append(b, { ...edge, to: a });
    }
  }
  const nearest = (point: Point): { id: string; metres: number } | null => {
    let best: string | null = null; let metres = Infinity;
    for (const [id, candidate] of points) {
      const d = distance(point, candidate);
      if (d < metres) { metres = d; best = id; }
    }
    // A path graph can be used only when the endpoint is genuinely on/near it.
    return best !== null && metres <= 50 ? { id: best, metres } : null;
  };
  const startSnap = nearest(origin); const endSnap = nearest(destination);
  if (!startSnap || !endSnap) return null;
  const start = startSnap.id; const end = endSnap.id;
  const open = new Set([start]); const score = new Map([[start, 0]]);
  const previous = new Map<string, { from: string; edge: Edge }>();
  while (open.size) {
    let current = ""; let lowest = Infinity;
    for (const id of open) {
      const candidate = (score.get(id) ?? Infinity) + distance(points.get(id)!, points.get(end)!);
      if (candidate < lowest) { current = id; lowest = candidate; }
    }
    if (current === end) break;
    open.delete(current);
    for (const edge of graph.get(current) ?? []) {
      const candidate = (score.get(current) ?? Infinity) + edge.cost;
      if (candidate >= (score.get(edge.to) ?? Infinity)) continue;
      score.set(edge.to, candidate); previous.set(edge.to, { from: current, edge }); open.add(edge.to);
    }
  }
  if (start !== end && !previous.has(end)) return null;
  const edges: Edge[] = []; const line = [points.get(end)!];
  let cursor = end;
  while (cursor !== start) {
    const item = previous.get(cursor);
    if (!item) return null;
    edges.unshift(item.edge); cursor = item.from; line.unshift(points.get(cursor)!);
  }
  const records = [...new Map(edges.map((edge) => [edge.record.id, edge.record])).values()];
  const unknownSurfaceCount = edges.filter((edge) => edge.unknownSurface).length;
  const unknownAccessCount = edges.filter((edge) => edge.unknownAccess).length;
  const notes = [
    ...(startSnap.metres > ENDPOINT_GAP_NOTE_METRES ? [gapNote("start", startSnap.metres)] : []),
    ...(endSnap.metres > ENDPOINT_GAP_NOTE_METRES ? [gapNote("destination", endSnap.metres)] : []),
  ];
  const endpointGap = startSnap.metres > ENDPOINT_GAP_NOTE_METRES || endSnap.metres > ENDPOINT_GAP_NOTE_METRES;
  return {
    status: unknownSurfaceCount || unknownAccessCount || endpointGap ? "unknown" : "step-free",
    distanceMetres: edges.reduce((sum, edge) => sum + edge.metres, 0) + startSnap.metres + endSnap.metres,
    path: line, recordIds: records.map((record) => record.id),
    unknownSurfaceCount, unknownAccessCount,
    endpointGapMetres: { origin: startSnap.metres, destination: endSnap.metres },
    notes,
    evidence: records.flatMap((record) => evidenceFor(record, sources)),
  };
}
