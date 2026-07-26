#!/usr/bin/env python3
"""
Pipeline output  ->  animated-trade-flows/data/prepared-trade-data.parquet.gzip

Run this once (and again whenever the pipeline output changes). Everything after
it — `prepare_data.py` and the page itself — works from the local parquet, so the
whole `animated-trade-flows/` folder can be copied into another repository without
dragging `results/` (which is gitignored) along with it.

    python3 animated-trade-flows/scripts/export_local_data.py

Needs **polars** (already a project dependency, see workflow/envs/polars.yaml).
This is the one step that does; `prepare_data.py` keeps a stdlib fallback.

What lands in the parquet: only the rows and columns the visualisation actually
draws — the three FAO divisions, the four value columns, the years in range, minus
self-trade and countries with no centroid, and only the top `KEEP_PER_YEAR` flows
per division-year (unioned across the four value columns, so the page's top-N is
exact whichever column the viewer picks).
"""

from __future__ import annotations

import sys
from pathlib import Path

import polars as pl

HERE = Path(__file__).resolve().parent
APP = HERE.parent                       # animated-trade-flows/
REPO = APP.parent                       # project root

# ⭐ SOURCE — the pipeline's mirror-flow table (semicolon-separated, ~36 MB).
SOURCE_CSV = REPO / "results/network_analysis/country_lvl/intermediary/mirror_flows.csv"

# ⭐ OUTPUT — the local copy the viz builds from.
OUTPUT_PARQUET = APP / "data/prepared-trade-data.parquet.gzip"

CENTROIDS_CSV = APP / "data/centroids.csv"

# ⭐ PRODUCTS — every FAO division to carry. The page's product menu is built from
#    whatever ends up in here.
DIVISIONS = ["01", "05", "07"]

# ⭐ How many flows per division-year to keep, ranked separately by each value
#    column and unioned. The page draws `arcs.topN` (600) of them.
KEEP_PER_YEAR = 400

VALUE_FIELDS = ["net_wgt_exp", "primary_value_exp", "net_wgt_imp", "primary_value_imp"]
YEAR_MIN, YEAR_MAX = 1996, 2023


def main() -> int:
    if not SOURCE_CSV.exists():
        sys.exit(f"source CSV not found: {SOURCE_CSV}\n"
                 f"Run the Snakemake pipeline first — this script is only needed when the "
                 f"pipeline output changes.")

    known = (
        pl.read_csv(CENTROIDS_CSV)
        .filter(pl.col("lat").is_not_null() & pl.col("lon").is_not_null())
        .get_column("iso3")
        .to_list()
    )
    print(f"centroids: {len(known)} usable")

    df = (
        pl.read_csv(
            SOURCE_CSV,
            separator=";",
            schema_overrides={"fao_code_agg": pl.Utf8, "period": pl.Int64},
        )
        .filter(
            pl.col("fao_code_agg").is_in(DIVISIONS)
            & pl.col("period").is_between(YEAR_MIN, YEAR_MAX)
            & (pl.col("exporter_iso") != pl.col("importer_iso"))
            & pl.col("exporter_iso").is_in(known)
            & pl.col("importer_iso").is_in(known)
        )
        .select(
            ["period", "exporter_iso", "exporter_desc", "importer_iso", "importer_desc",
             "fao_code_agg", "fao_product_agg"] + VALUE_FIELDS
        )
        .with_columns([pl.col(f).fill_null(0.0) for f in VALUE_FIELDS])
        .group_by(["fao_code_agg", "fao_product_agg", "period",
                   "exporter_iso", "exporter_desc", "importer_iso", "importer_desc"])
        .agg([pl.col(f).sum() for f in VALUE_FIELDS])
    )
    print(f"rows after filtering: {df.height:,}")

    # keep the union of the top KEEP_PER_YEAR by each value column, per division-year
    keep = None
    for field in VALUE_FIELDS:
        ranked = (
            df.filter(pl.col(field) > 0)
            .sort(field, descending=True)
            .group_by(["fao_code_agg", "period"], maintain_order=True)
            .head(KEEP_PER_YEAR)
            .select(["fao_code_agg", "period", "exporter_iso", "importer_iso"])
        )
        keep = ranked if keep is None else pl.concat([keep, ranked])
    keep = keep.unique()

    out = df.join(keep, on=["fao_code_agg", "period", "exporter_iso", "importer_iso"],
                  how="inner").sort(["fao_code_agg", "period", "primary_value_imp"],
                                    descending=[False, False, True])

    OUTPUT_PARQUET.parent.mkdir(parents=True, exist_ok=True)
    out.write_parquet(OUTPUT_PARQUET, compression="gzip")

    size_mb = OUTPUT_PARQUET.stat().st_size / 1e6
    print(f"\nwrote {OUTPUT_PARQUET.relative_to(REPO)}  ({out.height:,} rows, {size_mb:.2f} MB)")
    for div, sub in out.group_by("fao_code_agg", maintain_order=True):
        code = div[0] if isinstance(div, tuple) else div
        print(f"  division {code}: {sub.height:,} rows, "
              f"{sub.get_column('period').n_unique()} years, "
              f"product = {sub.get_column('fao_product_agg')[0]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
