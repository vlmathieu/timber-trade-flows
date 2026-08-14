#!/usr/bin/env python3
"""
Local trade data  ->  data/flows.js  (the payload the page loads)

    python3 animated-trade-flows/scripts/prepare_data.py

Reads `data/prepared-trade-data.parquet.gzip` — the committed local copy, so a
fresh clone can rebuild the payload without the pipeline's `results/` folder.
Falls back to the pipeline CSV if the parquet is missing.

**Dependency note.** This script used to be standard-library only. Reading parquet
needs a library, so it now requires **polars** (already a project dependency, see
workflow/envs/polars.yaml). The *page* still needs nothing — `data/flows.js` is
committed — so only regenerating the payload has this requirement.

Payload shape
-------------
window.TRADE_FLOWS = {
  meta:  {products:[{code,label,product,years}], valueFields, keptPerYear, generated, source},
  nodes: [[iso3, name, lat, lon, region], ...],          // shared by every product
  flows: {"01": {"1996": [[originIdx, destIdx, v0, v1, v2, v3], ...], ...}, "05": {...}}
}
`v0..v3` follow meta.valueFields order; every value is rounded to an integer.
"""

from __future__ import annotations

import csv
import json
import os
import sys
from datetime import date
from pathlib import Path

try:
    import polars as pl
except ImportError:                                   # pragma: no cover
    pl = None

HERE = Path(__file__).resolve().parent
APP = HERE.parent                       # animated-trade-flows/
REPO = APP.parent                       # project root

# ⭐ INPUT — the local copy, written by pipeline/build_data.py (stage 5).
SOURCE_PARQUET = APP / "data/prepared-trade-data.parquet.gzip"

# Fallback only: the pipeline's own output (gitignored, may not exist).
SOURCE_CSV = REPO / "results/network_analysis/country_lvl/intermediary/mirror_flows.csv"

# ⭐ CENTROID LOOKUP — iso3,name,lat,lon,region. Edit that file to fix coordinates.
CENTROIDS_CSV = APP / "data/centroids.csv"

OUTPUT_JS = APP / "data/flows.js"

# ⭐ PRODUCT LABELS — what the title menu shows. Anything not listed falls back to
#    the FAO product name from the data.
#    Every FAO division is listed, so adding a product to pipeline/config.yaml
#    needs no edit here. Anything unlisted falls back to the FAO product name.
LABELS = {
    "01": "Roundwood",
    "02": "Wood simply worked",
    "03": "Chips and residues",
    "04": "Wood pellets",
    "05": "Sawnwood",
    "06": "Veneer sheets",
    "07": "Wood-based panels",
    "08": "Wood pulp",
    "09": "Other pulp",
    "10": "Recovered paper",
    "11": "Paper and paperboard",
    "12": "Cork",
    "13": "Secondary wood products",
    "14": "Secondary paper products",
}

VALUE_FIELDS = ["net_wgt_exp", "primary_value_exp", "net_wgt_imp", "primary_value_imp"]

# Recorded in the payload's meta block only — the cut itself was already made by
# pipeline/build_data.py, which passes the value it used. There is no year range
# here on purpose: the pipeline owns year filtering, so a new year added to
# pipeline/config.yaml flows straight through.
KEEP_PER_YEAR = int(os.environ.get("KEEP_PER_YEAR", 400))


def load_centroids(path: Path) -> dict[str, list]:
    """iso3 -> [name, lat, lon, region]. Rows without coordinates are dropped."""
    out = {}
    with path.open(newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            iso = (row["iso3"] or "").strip()
            lat, lon = (row["lat"] or "").strip(), (row["lon"] or "").strip()
            if not iso or not lat or not lon:
                continue
            out[iso] = [row["name"].strip(), float(lat), float(lon),
                        (row["region"] or "Other").strip()]
    return out


def read_rows() -> tuple[list[dict], str]:
    """Every row that ships, from the local parquet or (fallback) the pipeline CSV."""
    if SOURCE_PARQUET.exists():
        if pl is None:
            sys.exit("polars is required to read the local parquet.\n"
                     "Install it, or delete the parquet to fall back to the pipeline CSV.")
        df = pl.read_parquet(SOURCE_PARQUET)
        return df.to_dicts(), str(SOURCE_PARQUET.relative_to(REPO))

    if not SOURCE_CSV.exists():
        sys.exit(f"neither {SOURCE_PARQUET.name} nor the pipeline CSV was found.\n"
                 f"Run pipeline/build_data.py first — see pipeline/README.md.")
    if pl is None:
        sys.exit("polars is required. See the dependency note at the top of this file.")
    df = pl.read_csv(SOURCE_CSV, separator=";",
                     schema_overrides={"fao_code_agg": pl.Utf8, "period": pl.Int64})
    return df.to_dicts(), str(SOURCE_CSV.relative_to(REPO))


def main() -> int:
    centroids = load_centroids(CENTROIDS_CSV)
    rows, source = read_rows()
    print(f"centroids: {len(centroids)} usable")
    print(f"source: {source} ({len(rows):,} rows)")

    nodes: list[list] = []
    node_idx: dict[str, int] = {}

    def node_id(iso: str) -> int:
        if iso not in node_idx:
            name, lat, lon, region = centroids[iso]
            node_idx[iso] = len(nodes)
            nodes.append([iso, name, lat, lon, region])
        return node_idx[iso]

    flows: dict[str, dict[str, list]] = {}
    products: dict[str, str] = {}
    skipped = 0

    for row in rows:
        div = row["fao_code_agg"]
        year = int(row["period"])
        o, d = row["exporter_iso"], row["importer_iso"]
        if o == d or o not in centroids or d not in centroids:
            skipped += 1
            continue
        products.setdefault(div, row.get("fao_product_agg") or div)
        vals = [round(float(row[f] or 0)) for f in VALUE_FIELDS]
        if not any(vals):
            continue
        flows.setdefault(div, {}).setdefault(str(year), []).append(
            [node_id(o), node_id(d)] + vals)

    # biggest first: the page slices its top-N straight off the front
    vi = 2 + VALUE_FIELDS.index("primary_value_imp")
    for div in flows:
        for year in flows[div]:
            flows[div][year].sort(key=lambda r: r[vi], reverse=True)

    meta_products = []
    for div in sorted(flows):
        years = sorted(int(y) for y in flows[div])
        meta_products.append({
            "code": div,
            "label": LABELS.get(div, products[div].title()),
            "product": products[div],
            "years": years,
        })
        total = sum(len(v) for v in flows[div].values())
        print(f"  division {div} ({LABELS.get(div, products[div])}): "
              f"{total:,} flows over {len(years)} years")

    payload = {
        "meta": {
            "products": meta_products,
            "valueFields": VALUE_FIELDS,
            "keptPerYear": KEEP_PER_YEAR,
            "generated": date.today().isoformat(),
            "source": source,
        },
        "nodes": nodes,
        "flows": flows,
    }

    OUTPUT_JS.parent.mkdir(parents=True, exist_ok=True)
    with OUTPUT_JS.open("w", encoding="utf-8") as fh:
        fh.write("// Generated by scripts/prepare_data.py — do not edit by hand.\n")
        fh.write("window.TRADE_FLOWS = ")
        json.dump(payload, fh, separators=(",", ":"), ensure_ascii=False)
        fh.write(";\n")

    size_mb = OUTPUT_JS.stat().st_size / 1e6
    print(f"\nwrote {OUTPUT_JS.relative_to(REPO)}  "
          f"({len(nodes)} nodes, {len(meta_products)} products, {size_mb:.2f} MB)"
          + (f"; {skipped} rows skipped" if skipped else ""))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
