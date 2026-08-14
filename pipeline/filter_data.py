"""Stage 3 — trim, clean and aggregate flows to the FAO division level.

Adapted from `workflow/scripts/filter_data.py` in the paper repository. Changes:

  * the `primary_value_deflated` column is gone with the deflation step;
  * years come from an inclusive first/last pair rather than an exclusive stop;
  * an explicit filter on the divisions the map shows, so a download that pulled
    extra products cannot leak into the payload.

Everything else is deliberately unchanged — in particular the two behaviours
below, which look like bugs and are not.
"""

from __future__ import annotations

import re

import polars as pl


def format_col_names(col_names: list) -> dict:
    """Comtrade's camelCase and spaced names -> snake_case."""
    formatted = [re.sub(r"([a-z])([A-Z])", r"\1_\2", s) for s in col_names]
    formatted = [re.sub(" ", "_", s) for s in formatted]
    formatted = [s.lower() for s in formatted]
    return dict(zip(col_names, formatted))


SUM_COLS = ["net_wgt", "primary_value"]


def run(
    merged: pl.DataFrame,
    first: int,
    last: int,
    excluded_iso: list,
    col_keep: list,
    divisions_agg: list,
) -> pl.DataFrame:
    data = (
        merged.select(col_keep)
        .rename(format_col_names(col_keep))
        .filter(
            # `period` is a String throughout — Comtrade returns it that way and
            # the downstream joins depend on it. Compare as strings.
            pl.col("period") >= str(first),
            pl.col("period") <= str(last),
            pl.col("fao_code_agg").is_in(divisions_agg),
            # Drop aggregate pseudo-reporters ('World', 'Areas, nes', …).
            ~pl.col("reporter_iso").str.contains("|".join(excluded_iso)),
            ~pl.col("partner_iso").str.contains("|".join(excluded_iso)),
            # Drop self-trade.
            pl.col("reporter_desc") != pl.col("partner_desc"),
        )
        .unique()
    )

    if data.height == 0:
        raise ValueError(
            "no rows survived filtering. Check that years.first/last overlap the "
            "downloaded period and that fao_divisions_agg matches fao_divisions."
        )

    # Drop implausibly small flows: below the 5th percentile of weight and of
    # value. Computed PER aggregated product, because divisions differ by orders
    # of magnitude and one global threshold would erase a whole small division.
    # Applied to raw flows, before aggregation.
    thresholds = (
        data.group_by("fao_product_agg")
        .agg(
            pl.col("net_wgt").quantile(0.05).alias("min_weight"),
            pl.col("primary_value").quantile(0.05).alias("min_value"),
        )
        .sort("fao_product_agg")
    )

    data = (
        data.join(thresholds, on="fao_product_agg", how="left")
        .filter(
            # The is_null() arm is load-bearing: an unreported net weight must
            # survive as null. Divisions 01 and 05 have a well-known gap over
            # 2000-2006 where large reporters filed a USD value with no weight,
            # and that gap is a documented data-quality signal — see
            # docs/DECISIONS.md. Only reported-but-tiny flows are removed.
            (pl.col("net_wgt") > pl.col("min_weight")) | pl.col("net_wgt").is_null(),
            (pl.col("primary_value") > pl.col("min_value"))
            | pl.col("primary_value").is_null(),
        )
        .drop(["min_weight", "min_value"])
    )

    # Round to whole kilograms and whole US dollars — the units Comtrade reports
    # in — immediately before summing, and only here. This is what makes the
    # pipeline reproducible: polars sums in parallel and float addition is not
    # associative, so fractional addends give a last-bit-different total on every
    # run. Harmless in itself, but it lands on a rounding boundary often enough
    # to flip a few values by 1 and churn the whole 1.9 MB payload in git on
    # every rebuild. Integer addends sum exactly whatever the order (totals stay
    # well inside 2^53).
    #
    # After the percentile filter, never before it: rounding first would nudge
    # the thresholds and change which flows are dropped, which is a real change
    # to the data rather than a cosmetic one. Nulls round to null.
    data = data.with_columns([pl.col(c).round(0) for c in SUM_COLS])

    # Sum to the FAO division. Guarded sum: a group whose values are ALL null
    # aggregates to null, not 0. A plain sum would turn "nobody reported a
    # weight" into "a weight of zero was reported", which is a different and
    # false claim. Groups with at least one value sum exactly as a plain sum.
    groupby_cols = [c for c in data.columns if c not in SUM_COLS]
    data = data.group_by(groupby_cols).agg(
        pl.when(pl.col(SUM_COLS).count() > 0).then(pl.sum(SUM_COLS))
    )

    years = sorted(data["period"].unique().to_list())
    print(
        f"filtered: {data.height:,} rows, "
        f"{len(years)} years ({years[0]}–{years[-1]}), "
        f"divisions {sorted(data['fao_code_agg'].unique().to_list())}"
    )
    return data
