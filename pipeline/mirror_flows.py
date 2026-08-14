"""Stage 4 — pair each bilateral flow's two reports into a single mirror row.

Adapted from the first half of `workflow/scripts/network_objects.py` in the
paper repository. The second half of that script builds pickled edge lists for
the network metrics; the map never touches them, so they are not ported.

Every bilateral flow appears twice in Comtrade: once as the exporter's export
report, once as the importer's import report. The two rarely agree — different
valuation (FOB vs CIF), different timing, different diligence. This stage joins
them side by side and **keeps both**, producing four value columns:

    net_wgt_exp   primary_value_exp    (what the exporter said)
    net_wgt_imp   primary_value_imp    (what the importer said)

Never average them, and never substitute one for the other. The gap between the
two is a data-quality signal the map deliberately exposes — the viewer picks
which report to draw. See docs/DECISIONS.md.
"""

from __future__ import annotations

import polars as pl


def one_side_flows(
    data: pl.DataFrame,
    flow_code: str,
    flow_type: tuple = ("wgt", "value"),
    trader_role: tuple = ("reporter", "partner"),
) -> pl.DataFrame:
    """Extract one side of the mirror — exporter reports (X) or importer (M).

    Relabels reporter/partner to exporter/importer according to which side is
    reporting, and suffixes the value columns so the two sides can be joined
    without colliding.
    """
    valid = {"M", "X"}
    if flow_code not in valid:
        raise ValueError(f"flow_code must be one of {valid}, got {flow_code!r}")

    flows = [c for c in data.columns if any(s in c for s in flow_type)]
    traders = [c for c in data.columns if any(s in c for s in trader_role)]

    if flow_code == "X":
        # The reporter is the exporter, the partner is the importer.
        rename = {
            c: c.replace("reporter", "exporter").replace("partner", "importer")
            for c in traders
        } | {c: f"{c}_exp" for c in flows}
    else:
        # The reporter is the importer, the partner is the exporter.
        rename = {
            c: c.replace("reporter", "importer").replace("partner", "exporter")
            for c in traders
        } | {c: f"{c}_imp" for c in flows}

    return data.filter(pl.col("flow_code") == flow_code).rename(rename).drop("flow_code")


def compute_mirror_flows(
    data: pl.DataFrame, report_suffix: tuple = ("_imp", "_exp")
) -> pl.DataFrame:
    """Join the export-side and import-side reports of the same flow."""
    exp_flow = one_side_flows(data, "X")
    imp_flow = one_side_flows(data, "M")

    # Join on everything that identifies the flow — year, both countries, the
    # product — i.e. every column that is not one side's reported value.
    join_col = [c for c in exp_flow.columns if not any(s in c for s in report_suffix)]

    # Outer join: a flow reported by only one side must survive, with the other
    # side's columns null. Those one-sided flows are most of the mirror gap.
    return exp_flow.join(imp_flow, on=join_col, how="full", coalesce=True)


def run(filtered: pl.DataFrame) -> pl.DataFrame:
    mirror = compute_mirror_flows(filtered)

    both = mirror.filter(
        pl.col("primary_value_exp").is_not_null()
        & pl.col("primary_value_imp").is_not_null()
    ).height
    print(
        f"mirror flows: {mirror.height:,} rows "
        f"({both:,} reported by both sides, {mirror.height - both:,} by one)"
    )
    return mirror
