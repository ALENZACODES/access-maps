import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import schema from "../src/pack/manifest.schema.json";
import {
  METROLINX_ACCEPTED_ON,
  METROLINX_AUA_LEGEND,
  METROLINX_OGL_LINE,
  METROLINX_PACK_ATTRIBUTION,
  METROLINX_PACK_LICENCE,
  METROLINX_PACK_LICENCE_URL,
  LTC_AVAILABILITY_NOTICE_EN,
  LTC_AVAILABILITY_NOTICE_FR,
  LTC_PACK_ATTRIBUTION,
  LTC_PACK_LICENCE,
  LTC_PACK_LICENCE_URL,
  buildWebPack,
  holdReason,
  isHeldMiWay,
  normalizeName,
  searchHit,
} from "../src/pack/build.js";
import { cellBBox, makeRegions, overlaps } from "../src/pack/regions.js";
import { verifyWebPack } from "../src/pack/verify.js";
import { readRegistry, type SourceEntry } from "../src/registry.js";
import type { DataRecord } from "../src/model/records.js";

const roots: string[] = [];
const commit = "2c01751faf39854bb849dae00b804cf881e72287";
const date = "2026-11-15T00:00:00.000Z";
const cell = "n43.5_w079.5";

function record(id: string, name: string, sourceId = "osm-ontario"): DataRecord {
  const field = (value: string | number) => ({ value, source_id: sourceId, licence: "ODbL-1.0", retrieved_at: "2026-11-13", tier: 0 as const });
  return { id, tranche: "venue", region: cell, fields: {
    name: field(name), latitude: field(43.7), longitude: field(-79.4),
  } };
}

function transitRecord(id: string, name: string, sourceId: string, licence: string): DataRecord {
  const field = (value: string | number) => ({
    value, source_id: sourceId, licence, retrieved_at: "2026-11-15", tier: 1 as const,
  });
  return { id, tranche: "transit", region: cell, fields: {
    stop_name: field(name), stop_lat: field(43.7), stop_lon: field(-79.4),
  } };
}

async function fixture(): Promise<{ data: string; out: string }> {
  const root = await mkdtemp(path.join(tmpdir(), "web-pack-"));
  roots.push(root);
  const data = path.join(root, "data");
  const out = path.join(root, "pack", "v1");
  const fixtureFiles: Array<[string, string, DataRecord[]]> = [
    ["venues", "osm-ontario", [record("known", "École"), record("unnamed", "UNKNOWN")]],
    ["transit", "metrolinx-go", [transitRecord(
      "go-stop",
      "Exhibition GO",
      "metrolinx-go",
      METROLINX_PACK_LICENCE,
    )]],
    ["transit", "gtfs-ltc", [transitRecord(
      "ltc-stop",
      "Dundas and Richmond",
      "gtfs-ltc",
      "LTC Open Data Terms of Use",
    )]],
  ];
  for (const [kind, source, records] of fixtureFiles) {
    const dir = path.join(data, kind, source);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${cell}.ndjson.gz`), gzipSync(`${records.map((entry) => JSON.stringify(entry)).join("\n")}\n`));
  }
  return { data, out };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("Ontario web pack", () => {
  it("packs Metrolinx GO/UP with AUA provenance and includes LTC with the Terms of Use notice", () => {
    const registry = readRegistry(process.cwd());
    const ids = new Set(registry.sources.map((source) => source.id));
    expect(ids.has("gtfs-miway")).toBe(false);
    expect(ids.has("gtfs-go-transit")).toBe(false);
    expect(ids.has("gtfs-up-express")).toBe(false);
    const ltc = registry.sources.find((source) => source.id === "gtfs-ltc")!;
    expect(holdReason(ltc)).toBeNull();
    expect(ltc.licence_url).toBe(LTC_PACK_LICENCE_URL);
    expect(ltc.licence_id).toBe(LTC_PACK_LICENCE);
    expect(ltc.attribution).toBe(LTC_PACK_ATTRIBUTION);
    expect(ltc.attribution).toContain(LTC_AVAILABILITY_NOTICE_EN);
    expect(ltc.attribution).toContain(LTC_AVAILABILITY_NOTICE_FR);
    expect(LTC_AVAILABILITY_NOTICE_FR).toContain("\u00a0:");
    expect(LTC_AVAILABILITY_NOTICE_FR).toContain("d\u2019utilisation");
    expect(LTC_AVAILABILITY_NOTICE_FR).not.toMatch(/[!?;]/);
    expect(registry.sources.find((source) => source.id === "metrolinx-go")!.notes).toMatch(/5:59 PM ET/);
    expect(ltc.notes).toMatch(/5:59 PM ET/);
    expect(holdReason(registry.sources.find((source) => source.id === "gtfs-ttc")!)).toBeNull();
    for (const id of ["metrolinx-go", "metrolinx-up"] as const) {
      const source = registry.sources.find((entry) => entry.id === id);
      expect(source, id).toBeDefined();
      expect(holdReason(source!)).toBeNull();
      expect(source!.licence_id).toBe(METROLINX_PACK_LICENCE);
      expect(source!.licence_url).toBe(METROLINX_PACK_LICENCE_URL);
      expect(source!.retrieved_at).toBe(METROLINX_ACCEPTED_ON);
      expect(source!.attribution).toBe(METROLINX_PACK_ATTRIBUTION);
      expect(source!.attribution).toContain(METROLINX_AUA_LEGEND);
      expect(source!.attribution).toContain(METROLINX_OGL_LINE);
    }
  });

  it("folds French accents and keeps unknown names nullable", () => {
    expect(normalizeName("École, Saint-Étienne !")).toBe("ecole saint etienne");
    expect(searchHit(record("x", "UNKNOWN"))).toMatchObject({ name: null, nameNorm: "" });
  });

  it("copies the address, municipality, kind and source into a search line only when the record states them", () => {
    const field = (value: string | number) => ({ value, source_id: "osm-ontario", licence: "ODbL-1.0", retrieved_at: "2026-11-13", tier: 0 as const });
    const hall: DataRecord = { id: "hall", tranche: "venue", region: cell, fields: {
      name: field("City Hall"), lat: field(43.65), lon: field(-79.38),
      addr_housenumber: field("100"), addr_street: field("  Queen St  W "), addr_city: field("Toronto"),
      addr_postcode: field("UNKNOWN"), category: field("townhall"),
    } };
    expect(searchHit(hall, "osm-ontario")).toEqual({
      id: "hall", tranche: "venue", name: "City Hall", nameNorm: "city hall", lat: 43.65, lon: -79.38,
      addr: "100 Queen St W", city: "Toronto", kind: "townhall", src: "osm-ontario", tier: 0,
    });
    // A street with no number is still an address; a number with no street is not.
    const street: DataRecord = { ...hall, fields: { ...hall.fields, addr_housenumber: field("UNKNOWN") } };
    expect(searchHit(street, "osm-ontario").addr).toBe("Queen St W");
    const numberOnly: DataRecord = { ...hall, fields: { ...hall.fields, addr_street: field("UNKNOWN") } };
    expect(searchHit(numberOnly, "osm-ontario")).not.toHaveProperty("addr");
    // UNKNOWN is never written as a value, and an absent field adds no key.
    const bare = searchHit(record("x", "Somewhere"), "osm-ontario");
    expect(Object.keys(bare).sort()).toEqual(["id", "lat", "lon", "name", "nameNorm", "src", "tier", "tranche"]);
    expect(Object.keys(searchHit(record("x", "Somewhere"))).sort()).toEqual(["id", "lat", "lon", "name", "nameNorm", "tier", "tranche"]);
    // The tier is the name's own; with no name there is no tier to give.
    expect(searchHit(transitRecord("s", "Union", "metrolinx-go", "x"), "metrolinx-go").tier).toBe(1);
    expect(searchHit(record("x", "UNKNOWN"), "osm-ontario")).not.toHaveProperty("tier");
    // A washroom's single address line and type are used as written.
    const washroom: DataRecord = { id: "w", tranche: "washroom", region: cell, fields: {
      lat: field(42.3), lon: field(-82.9), address: field("3265 Forest Glade Dr"), facility_type: field("Washroom Building"),
    } };
    expect(searchHit(washroom, "windsor-washrooms")).toMatchObject({ name: null, addr: "3265 Forest Glade Dr", kind: "Washroom Building", src: "windsor-washrooms" });
    expect(searchHit(transitRecord("s", "Union", "metrolinx-go", "x"), "metrolinx-go")).not.toHaveProperty("kind");
    // A path has no name or point to search by, so its line stays as short as before.
    const pathRecord: DataRecord = { id: "p", tranche: "path", region: cell, fields: { kind: field("footway"), addr_street: field("Queen St W") } };
    expect(searchHit(pathRecord, "osm-ontario")).toEqual({ id: "p", tranche: "path", name: null, nameNorm: "", lat: null, lon: null });
  });

  it("uses southwest corners, not centre points, for cells", () => {
    expect(cellBBox(cell)).toEqual([-79.5, 43.5, -79, 44]);
    expect(cellBBox("n44.0_w080.0")).toEqual([-80, 44, -79.5, 44.5]);
    expect(overlaps(cellBBox(cell), [-79, 43.5, -78.5, 44])).toBe(false);
    expect(makeRegions([cell]).find((region) => region.id === "ontario-all")?.cells).toEqual([cell]);
  });

  it("builds schema-valid, deterministic, filtered indexes and verifies hashes and counts", async () => {
    const { data, out } = await fixture();
    const options = { data, out, sourceCommit: commit, builtAt: date };
    const manifest = await buildWebPack(options);
    const ajv = new Ajv2020({ allErrors: true });
    addFormats(ajv);
    const valid = ajv.compile(schema);
    expect(valid(manifest), JSON.stringify(valid.errors)).toBe(true);
    expect(manifest.counts.records).toBe(4);
    expect(manifest.counts.bySource).toEqual({ "gtfs-ltc": 1, "metrolinx-go": 1, "osm-ontario": 2 });
    expect(manifest.tranches.venue?.cells[cell]?.parts).toHaveLength(1);
    expect(manifest.tranches.transit?.cells[cell]?.parts).toEqual([
      expect.objectContaining({ path: `transit/gtfs-ltc/${cell}.ndjson.gz`, sourceId: "gtfs-ltc", count: 1 }),
      expect.objectContaining({ path: `transit/metrolinx-go/${cell}.ndjson.gz`, sourceId: "metrolinx-go", count: 1 }),
    ]);
    expect(manifest.sources.find((source) => source.sourceId === "gtfs-miway")).toBeUndefined();
    expect(manifest.sources.find((source) => source.sourceId === "gtfs-ltc")).toMatchObject({
      inWebPack: true,
      heldReason: null,
      licence: LTC_PACK_LICENCE,
      licenceUrl: LTC_PACK_LICENCE_URL,
      attribution: LTC_PACK_ATTRIBUTION,
    });
    const go = manifest.sources.find((source) => source.sourceId === "metrolinx-go");
    expect(go).toMatchObject({
      inWebPack: true,
      heldReason: null,
      licence: METROLINX_PACK_LICENCE,
      licenceUrl: METROLINX_PACK_LICENCE_URL,
      retrieved: METROLINX_ACCEPTED_ON,
      attribution: METROLINX_PACK_ATTRIBUTION,
    });
    expect(go?.attribution).toContain(METROLINX_AUA_LEGEND);
    expect(go?.attribution).toContain(METROLINX_OGL_LINE);
    const index = JSON.parse(gunzipSync(await readFile(path.join(out, "search", `${cell}.json.gz`))).toString());
    expect(index).toHaveLength(4);
    expect(index[0]).toMatchObject({ name: "Dundas and Richmond", nameNorm: "dundas and richmond", lat: 43.7, lon: -79.4, tranche: "transit" });
    expect(index[1]).toMatchObject({ name: "Exhibition GO", nameNorm: "exhibition go", lat: 43.7, lon: -79.4, tranche: "transit" });
    expect(index[2]).toMatchObject({ name: "École", nameNorm: "ecole", lat: 43.7, lon: -79.4 });
    expect(index.map((hit: { src?: string }) => hit.src)).toEqual(["gtfs-ltc", "metrolinx-go", "osm-ontario", "osm-ontario"]);
    expect(index[3]).toMatchObject({ name: null, nameNorm: "" });
    await verifyWebPack({ data, out });
    const first = await readFile(path.join(out, "manifest.json"));
    const compressed = await readFile(path.join(out, "search", `${cell}.json.gz`));
    await buildWebPack(options);
    expect(await readFile(path.join(out, "manifest.json"))).toEqual(first);
    expect(await readFile(path.join(out, "search", `${cell}.json.gz`))).toEqual(compressed);
    await writeFile(path.join(out, "search", `${cell}.json.gz`), Buffer.from("corrupt"));
    await expect(verifyWebPack({ data, out })).rejects.toThrow();
  });
});

function sampleSource(id: string, name: string): SourceEntry {
  return {
    id,
    name,
    kind: "gtfs",
    url: "",
    download_url: "",
    licence_name: "UNKNOWN",
    licence_url: "",
    licence_id: "UNKNOWN",
    attribution: "",
    retrieved_at: "2026-11-15",
    tier: 1,
  };
}

describe("MiWay hold matching", () => {
  it("holds any id or name that contains or starts with miway, case-insensitively", () => {
    const held: Array<[string, string]> = [
      ["miway", "Mississauga Transit"],
      ["GTFS-MIWAY", "Transit"],
      ["gtfs-miway-alerts", "Transit"],
      ["agency-miway", "Something"],
      ["mississauga-gtfs", "MiWay"],
      ["mississauga-gtfs", "City of Mississauga MiWay"],
    ];
    for (const [id, name] of held) {
      expect(isHeldMiWay(id, name), `${id} / ${name}`).toBe(true);
      expect(holdReason(sampleSource(id, name)), `${id} / ${name}`).toMatch(/MiWay stays out/);
    }
    expect(isHeldMiWay("gtfs-ttc", "Toronto Transit Commission")).toBe(false);
    expect(isHeldMiWay("metrolinx-go", "GO Transit")).toBe(false);
    expect(isHeldMiWay("gtfs-ltc", "London Transit")).toBe(false);
    expect(holdReason(sampleSource("gtfs-ttc", "Toronto Transit Commission"))).toBeNull();
  });
});
