#!/usr/bin/env python3
"""Build the map's data payload, from UN Comtrade to data/flows.js.

    python3 pipeline/build_data.py                 # rebuild from the local raw download
    python3 pipeline/build_data.py --refresh       # re-download from Comtrade first

Six stages:

    1. fetch      UN Comtrade  ->  data/interim/uncomtrade_raw.parquet.gzip   (--refresh only)
    2. join       + FAO product codes
    3. filter     trim, clean, aggregate to FAO division
    4. mirror     pair each flow's exporter and importer reports
    5. payload    keep the top flows per division-year  ->  data/prepared-trade-data.parquet.gzip
    6. flows.js   scripts/prepare_data.py            ->  data/flows.js

Stages 2-6 are cheap and always run. Stage 1 is slow, needs an API key, and runs
only with --refresh — the raw download is cached in data/interim/ (gitignored).

Only stages 5 and 6 write files that are committed. A fresh clone already has
both, so nothing here is needed to *run* the map — only to update it.
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path

import polars as pl
import yaml

HERE = Path(__file__).resolve().parent
REPO = HERE.parent

CONFIG = HERE / "config.yaml"
CORRESPONDENCE = HERE / "correspondence_FAO_HS.json"

INTERIM = REPO / "data" / "interim"
RAW = INTERIM / "uncomtrade_raw.parquet.gzip"
MERGED = INTERIM / "merged.parquet.gzip"
FILTERED = INTERIM / "filtered.parquet.gzip"
MIRROR = INTERIM / "mirror_flows.parquet.gzip"

PREPARED = REPO / "data" / "prepared-trade-data.parquet.gzip"
CENTROIDS = REPO / "data" / "centroids.csv"
PREPARE_SCRIPT = REPO / "scripts" / "prepare_data.py"

# The four value columns the map can draw, in the order the payload stores them.
VALUE_FIELDS = ["net_wgt_exp", "primary_value_exp", "net_wgt_imp", "primary_value_imp"]


def load_env_file(path: Path) -> None:
    """Read simple KEY=value lines from .env into the environment.

    Values already set in the real environment win, so `comtrade_apikey=... python3 …`
    still overrides the file.
    """
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        os.environ.setdefault(key.strip(), value.strip().strip("\"'"))


def api_key() -> str:
    load_env_file(REPO / ".env")
    key = os.environ.get("comtrade_apikey")
    if not key:
        sys.exit(
            "--refresh needs a UN Comtrade API key.\n\n"
            "Register at https://comtradeplus.un.org/ then either:\n"
            "  echo 'comtrade_apikey=YOUR_KEY' >> .env      (gitignored, do this once)\n"
            "  export comtrade_apikey=YOUR_KEY              (this shell only)\n"
        )
    return key


def build_payload(
    mirror: pl.DataFrame, divisions_agg: list, keep_per_year: int, first: int, last: int
) -> pl.DataFrame:
    """Stage 5 — cut the mirror table down to what the browser actually draws.

    Keeps the top `keep_per_year` flows per division-year, ranked separately by
    each of the four value columns and then unioned, so the map's top-N is exact
    whichever measure the viewer picks.
    """
    centroids = (
        pl.read_csv(CENTROIDS)
        .filter(pl.col("lat").is_not_null() & pl.col("lon").is_not_null())
        .get_column("iso3")
        .to_list()
    )
    print(f"centroids: {len(centroids)} usable")

    data = (
        mirror.with_columns(pl.col("period").cast(pl.Int64))
        .filter(
            pl.col("fao_code_agg").is_in(divisions_agg),
            pl.col("period").is_between(first, last),
            pl.col("exporter_iso") != pl.col("importer_iso"),
            # A country with no centroid cannot be drawn at either end.
            pl.col("exporter_iso").is_in(centroids),
            pl.col("importer_iso").is_in(centroids),
        )
        .select(
            [
                "period",
                "exporter_iso",
                "exporter_desc",
                "importer_iso",
                "importer_desc",
                "fao_code_agg",
                "fao_product_agg",
            ]
            + VALUE_FIELDS
        )
        # Nulls become zeros only here, at the very end. They were kept null all
        # the way through so aggregation could not invent a reported zero; the
        # browser payload needs numbers, and the page treats 0 as "not drawn".
        #
        # Rounding to whole kg / USD before the sum below is what makes the
        # output reproducible. Polars sums in parallel and float addition is not
        # associative, so a fractional addend gives a last-bit-different total on
        # every run — which lands on a rounding boundary often enough to flip a
        # handful of values by 1 and churn the whole payload in git. Integer
        # addends sum exactly whatever the order (well inside 2^53).
        .with_columns([pl.col(f).fill_null(0.0).round(0) for f in VALUE_FIELDS])
        .group_by(
            [
                "fao_code_agg",
                "fao_product_agg",
                "period",
                "exporter_iso",
                "exporter_desc",
                "importer_iso",
                "importer_desc",
            ]
        )
        .agg([pl.col(f).sum() for f in VALUE_FIELDS])
    )

    keep = pl.concat(
        [
            data.filter(pl.col(field) > 0)
            .sort(field, descending=True)
            .group_by(["fao_code_agg", "period"], maintain_order=True)
            .head(keep_per_year)
            .select(["fao_code_agg", "period", "exporter_iso", "importer_iso"])
            for field in VALUE_FIELDS
        ]
    ).unique()

    return data.join(
        keep,
        on=["fao_code_agg", "period", "exporter_iso", "importer_iso"],
        how="inner",
    ).sort(
        # Biggest flow first — the page slices its top-N straight off the front.
        # The two ISO columns are only a tiebreak, but they are what makes the
        # output deterministic: polars' group_by does not preserve order, so
        # without them equal-valued rows land in a different order every run and
        # every rebuild produces a 1.9 MB diff in data/flows.js for no reason.
        ["fao_code_agg", "period", "primary_value_imp", "exporter_iso", "importer_iso"],
        descending=[False, False, True, False, False],
    )


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Build data/flows.js from UN Comtrade.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        "--refresh",
        action="store_true",
        help="re-download from UN Comtrade first (slow, needs comtrade_apikey)",
    )
    args = parser.parse_args()

    cfg = yaml.safe_load(CONFIG.read_text(encoding="utf-8"))
    first, last = cfg["years"]["first"], cfg["years"]["last"]
    if first > last:
        sys.exit(f"years.first ({first}) is after years.last ({last}).")

    INTERIM.mkdir(parents=True, exist_ok=True)
    correspondence = pl.read_json(CORRESPONDENCE)

    # ── 1. fetch ─────────────────────────────────────────────────────────────
    if args.refresh:
        print("\n[1/6] downloading from UN Comtrade")
        import fetch_uncomtrade

        raw = fetch_uncomtrade.run(
            apikey=api_key(),
            first=first,
            last=last,
            hs_versions=cfg["HS_version"],
            correspondence=correspondence,
            flow_codes=cfg["flowCode"],
            fao_divisions=cfg["fao_divisions"],
        )
        raw.write_parquet(RAW, compression="gzip")
        print(f"      wrote {RAW.relative_to(REPO)} ({RAW.stat().st_size / 1e6:.0f} MB)")
    else:
        if not RAW.exists():
            sys.exit(
                f"no local download at {RAW.relative_to(REPO)}.\n"
                f"Run with --refresh to fetch it (needs a UN Comtrade API key).\n\n"
                f"Note: you do not need this to *run* the map — data/flows.js is "
                f"committed. Only to rebuild it."
            )
        print(f"\n[1/6] using cached download {RAW.relative_to(REPO)}")
        raw = pl.read_parquet(RAW)
        print(f"      {raw.height:,} rows")

    # ── 2. join FAO codes ────────────────────────────────────────────────────
    print("\n[2/6] joining FAO product codes")
    import join_fao_code

    merged = join_fao_code.run(correspondence, raw)
    merged.write_parquet(MERGED, compression="gzip")

    # ── 3. filter and aggregate ──────────────────────────────────────────────
    print("\n[3/6] filtering and aggregating to FAO division")
    import filter_data

    filtered = filter_data.run(
        merged,
        first=first,
        last=last,
        excluded_iso=cfg["excluded_iso"],
        col_keep=cfg["col_keep"],
        divisions_agg=cfg["fao_divisions_agg"],
    )
    filtered.write_parquet(FILTERED, compression="gzip")

    # ── 4. mirror flows ──────────────────────────────────────────────────────
    print("\n[4/6] building mirror flows")
    import mirror_flows

    mirror = mirror_flows.run(filtered)
    mirror.write_parquet(MIRROR, compression="gzip")

    # ── 5. payload table ─────────────────────────────────────────────────────
    print("\n[5/6] cutting the browser payload")
    keep_per_year = cfg["keep_per_year"]
    prepared = build_payload(
        mirror, cfg["fao_divisions_agg"], keep_per_year, first, last
    )
    prepared.write_parquet(PREPARED, compression="gzip")
    print(
        f"      wrote {PREPARED.relative_to(REPO)} "
        f"({prepared.height:,} rows, {PREPARED.stat().st_size / 1e6:.2f} MB)"
    )
    for div, sub in prepared.group_by("fao_code_agg", maintain_order=True):
        code = div[0] if isinstance(div, tuple) else div
        print(
            f"      division {code}: {sub.height:,} rows, "
            f"{sub['period'].n_unique()} years, {sub['fao_product_agg'][0]}"
        )

    # ── 6. flows.js ──────────────────────────────────────────────────────────
    print("\n[6/6] writing data/flows.js")
    result = subprocess.run(
        [sys.executable, str(PREPARE_SCRIPT)],
        cwd=REPO,
        env={**os.environ, "KEEP_PER_YEAR": str(keep_per_year)},
    )
    if result.returncode != 0:
        return result.returncode

    print("\nDone. Open index.html, then commit data/flows.js and")
    print("data/prepared-trade-data.parquet.gzip if the result looks right.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
