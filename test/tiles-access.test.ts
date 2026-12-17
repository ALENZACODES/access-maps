import { describe, expect, it } from "vitest";
import { toFeature } from "../scripts/build-pmtiles.js";
import { fv, type Provenance } from "../src/model/provenance.js";
import { buildRecord } from "../src/model/records.js";

const ctx: Provenance = {
  source_id: "osm-ontario",
  licence: "ODbL-1.0",
  retrieved_at: "2026-11-13",
  tier: 0,
};

describe("tile accessibility status", () => {
  it("keeps tier 0, separates changing tables, and does not publish a collapsed licence", () => {
    const washroom = buildRecord(
      "washroom",
      "osm:node/blantyre",
      "n43.5_w079.5",
      {
        name: fv("Blantyre Park Outdoor Pool Washroom", ctx, { source_key: "name" }),
        lat: fv(43.65, ctx, { source_key: "lat" }),
        lon: fv(-79.38, ctx, { source_key: "lon" }),
        changing_table: fv("yes", ctx, { source_key: "changing_table" }),
        description: fv(
          'See <a href="https://www.toronto.ca/parks">Blantyre Park Outdoor Pool Washroom</a> closed for construction.',
          ctx,
          { source_key: "description" },
        ),
      },
      ctx,
    );
    const feature = toFeature(washroom, true);
    expect(feature?.props.tier).toBe("0");
    expect(feature?.props.changing_table).toBe("yes");
    expect(feature?.props.adult_changing_table).toBeUndefined();
    expect(feature?.props.licence).toBe("ODbL-1.0");
    expect(feature?.props.source_id).toBe("osm-ontario");
    expect(feature?.props.licence).not.toBe("mixed-open");
    expect(feature?.props.description).not.toMatch(/<[^>]+>/);
    expect(feature?.props.description).toContain("Blantyre Park Outdoor Pool Washroom");
    expect(feature?.props.closure).toBe("construction");
    expect(feature?.licenceFamily).toBe("odbl");
  });

  it("overrides wheelchair=yes when steps are recorded, and confirms an entrance separately", () => {
    const conflict = buildRecord(
      "venue",
      "osm:node/cafe",
      "n43.5_w079.5",
      {
        name: fv("Cafe", ctx, { source_key: "name" }),
        lat: fv(43.65, ctx, { source_key: "lat" }),
        lon: fv(-79.38, ctx, { source_key: "lon" }),
        category_group: fv("amenity", ctx, { source_key: "amenity" }),
        wheelchair: fv("yes", ctx, { source_key: "wheelchair" }),
        step_count: fv(4, ctx, { source_key: "step_count" }),
      },
      ctx,
    );
    const conflictFeature = toFeature(conflict, true);
    expect(conflictFeature?.props.step_free).toBe("no");
    expect(conflictFeature?.props.entrance_status).toBe("conflict");
    expect(conflictFeature?.props.wheelchair).toBe("yes");
    expect(conflictFeature?.props.tier).toBe("0");

    const general = buildRecord(
      "venue",
      "osm:node/library",
      "n43.5_w079.5",
      {
        name: fv("Library", ctx, { source_key: "name" }),
        lat: fv(43.66, ctx, { source_key: "lat" }),
        lon: fv(-79.39, ctx, { source_key: "lon" }),
        wheelchair: fv("yes", ctx, { source_key: "wheelchair" }),
      },
      ctx,
    );
    expect(toFeature(general, true)?.props.entrance_status).toBe("unknown");

    const entrance = buildRecord(
      "venue",
      "osm:node/door",
      "n43.5_w079.5",
      {
        name: fv("Main door", ctx, { source_key: "name" }),
        lat: fv(43.651, ctx, { source_key: "lat" }),
        lon: fv(-79.381, ctx, { source_key: "lon" }),
        category_group: fv("entrance", ctx, { source_key: "entrance" }),
        wheelchair: fv("yes", ctx, { source_key: "wheelchair" }),
        step_count: fv(0, ctx, { source_key: "step_count" }),
        door_width: fv("0.95", ctx, { source_key: "entrance:width" }),
      },
      ctx,
    );
    const entranceFeature = toFeature(entrance, true);
    expect(entranceFeature?.props.step_free).toBe("yes");
    expect(entranceFeature?.props.entrance_status).toBe("yes");
    expect(entranceFeature?.props.door_width).toBe("0.95");
    expect(entranceFeature?.props.tier).toBe("0");
  });

  it("keeps a non-ODbL record on its own licence and source id", () => {
    const open: Provenance = { source_id: "toronto-park-washrooms", licence: "OGL-Toronto-1.0", retrieved_at: "2026-11-13", tier: 0 };
    const record = buildRecord(
      "washroom",
      "toronto-park-washrooms:99",
      "n43.5_w079.5",
      {
        name: fv("Blantyre Park Outdoor Pool Washroom", open, { source_key: "name" }),
        lat: fv(43.65, open, { source_key: "lat" }),
        lon: fv(-79.38, open, { source_key: "lon" }),
        status: fv("closed", open, { source_key: "Comments" }),
      },
      open,
    );
    const feature = toFeature(record, true);
    expect(feature?.licenceFamily).toBe("other");
    expect(feature?.props.licence).toBe("OGL-Toronto-1.0");
    expect(feature?.props.source_id).toBe("toronto-park-washrooms");
    expect(feature?.props.closure).toBe("closed");
    expect(feature?.props.tier).toBe("0");
  });
});
