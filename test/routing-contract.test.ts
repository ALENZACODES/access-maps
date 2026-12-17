import { describe, expect, it } from "vitest";
import { distance } from "../packages/journey-data/src/geometry.js";
import { routeRolling, type RollProfile } from "../packages/journey-data/src/route.js";
import type { PackRecord } from "../packages/journey-data/src/pack-types.js";
import type { Provenance } from "../src/model/provenance.js";
import { mapOsmElement, type OsmElement } from "../src/osm/map.js";

const ctx: Provenance = {
  source_id: "osm-ontario",
  licence: "ODbL-1.0",
  retrieved_at: "2026-11-13",
  tier: 0,
};

const start: [number, number] = [-79.38, 43.65];
const end: [number, number] = [-79.379, 43.65];
const point = ([lon, lat]: [number, number]) => ({ lon, lat });

const clear = {
  highway: "footway",
  surface: "asphalt",
  kerb: "flush",
  step_count: "0",
  foot: "yes",
  wheelchair: "yes",
  access: "yes",
};

function way(id: string, tags: Record<string, string>, coordinates: [number, number][]): OsmElement {
  return { osmType: "way", osmId: id, tags, geometry: { type: "LineString", coordinates } };
}

function imported(elements: OsmElement[]): PackRecord[] {
  return elements.flatMap((element) => mapOsmElement(element, ctx)) as unknown as PackRecord[];
}

const stepFree: RollProfile = { stepFreeRequired: true };

describe("importer output through the rolling router", () => {
  const blocked = imported([
    way("stairs", { highway: "steps", surface: "concrete" }, [start, end]),
    way("no-foot", { ...clear, foot: "no" }, [start, end]),
    way("no-wheelchair", { ...clear, wheelchair: "no" }, [start, end]),
    way("private", { ...clear, access: "private" }, [start, end]),
    way("clear", clear, [start, [-79.3795, 43.6504], end]),
  ]);

  it("blocks a staircase with no step count, and blocks foot, wheelchair, and private prohibitions", () => {
    for (const profile of [stepFree, { stepFreeRequired: false }]) {
      const route = routeRolling(blocked, point(start), point(end), profile);
      expect(route?.recordIds).toEqual(["osm:way/clear"]);
      expect(route?.recordIds).not.toContain("osm:way/stairs");
      expect(route?.recordIds).not.toContain("osm:way/no-foot");
      expect(route?.recordIds).not.toContain("osm:way/no-wheelchair");
      expect(route?.recordIds).not.toContain("osm:way/private");
    }
    expect(routeRolling(imported([way("stairs", { highway: "steps" }, [start, end])]), point(start), point(end), stepFree)).toBeNull();
  });

  it("adds both endpoint gaps to the distance and will not call that span step-free", () => {
    const paths = imported([way("clear", clear, [start, end])]);
    const origin = { lat: 43.65018, lon: -79.38 };
    const destination = { lat: 43.65, lon: -79.37888 };
    const exact = routeRolling(paths, point(start), point(end), stepFree);
    const gapped = routeRolling(paths, origin, destination, stepFree);
    expect(exact?.status).toBe("step-free");
    expect(exact?.notes).toEqual([]);
    expect(gapped?.status).toBe("unknown");
    expect(gapped?.endpointGapMetres.origin).toBeGreaterThan(5);
    expect(gapped?.endpointGapMetres.destination).toBeGreaterThan(5);
    expect(gapped?.endpointGapMetres.origin).toBeLessThanOrEqual(50);
    expect(gapped?.endpointGapMetres.destination).toBeLessThanOrEqual(50);
    const edges = (gapped?.distanceMetres ?? 0) - (gapped?.endpointGapMetres.origin ?? 0) - (gapped?.endpointGapMetres.destination ?? 0);
    expect(gapped?.distanceMetres).toBeCloseTo(edges + (gapped?.endpointGapMetres.origin ?? 0) + (gapped?.endpointGapMetres.destination ?? 0), 6);
    expect(gapped?.distanceMetres).toBeGreaterThan(exact?.distanceMetres ?? 0);
    expect(distance(origin, point(start))).toBeCloseTo(gapped?.endpointGapMetres.origin ?? -1, 1);
    expect(gapped?.notes).toHaveLength(2);
    expect(gapped?.notes.join(" ")).toMatch(/start/);
    expect(gapped?.notes.join(" ")).toMatch(/destination/);
    expect(gapped?.notes.join(" ")).toMatch(/not a confirmed step-free/);
  });

  it("lets 5 percent, 8 percent, and unrestricted slope limits choose different paths", () => {
    const paths = imported([
      way("steep", { ...clear, incline: "10%" }, [start, end]),
      way("mid", { ...clear, incline: "6%" }, [start, [-79.3795, 43.65025], end]),
      way("gentle", { ...clear, incline: "3%" }, [start, [-79.3795, 43.6508], end]),
    ]);
    const at = (maxGradePercent: number | null) =>
      routeRolling(paths, point(start), point(end), { stepFreeRequired: true, maxGradePercent })?.recordIds;
    expect(at(5)).toEqual(["osm:way/gentle"]);
    expect(at(8)).toEqual(["osm:way/mid"]);
    expect(at(null)).toEqual(["osm:way/steep"]);
  });
});
