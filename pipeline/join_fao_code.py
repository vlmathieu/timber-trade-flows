"""Stage 2 — attach FAO forest-product codes to HS-coded Comtrade records.

Adapted from `workflow/scripts/join_fao_code.py` in the paper repository. Two
changes from that original:

  * it read the *deflated* Comtrade table (constant-USD columns produced by a
    World Bank deflation step). The map only ever draws current USD and net
    weight, so deflation is not part of this pipeline and the raw table is read
    instead;
  * the HS-revision mapping is an explicit dict rather than a positional zip.
    The original paired `sorted(classificationCode)` against a hand-built column
    list; if any revision happened to be absent from a download, every later
    revision silently joined against the wrong column. Same result when all
    revisions are present, but it cannot misalign.
"""

from __future__ import annotations

import polars as pl
import polars.selectors as cs

# Comtrade's classification code -> the correspondence table's column.
# H0 is HS 1992, which has no column of its own; 1996 is the nearest revision
# and the products in scope did not change between them.
HS_CODE_TO_COLUMN = {
    "H0": "HS 1996",
    "H1": "HS 1996",
    "H2": "HS 2002",
    "H3": "HS 2007",
    "H4": "HS 2012",
    "H5": "HS 2017",
    "H6": "HS 2022",
}


def join_uncomtrade_fao(
    correspondence: pl.DataFrame, uncomtrade: pl.DataFrame
) -> pl.DataFrame:
    """Join FAO product codes onto Comtrade rows, one HS revision at a time.

    Each revision is joined separately because `cmdCode` means a different
    product depending on which revision the reporter used that year.
    """
    present = sorted(uncomtrade["classificationCode"].unique().to_list())

    unknown = [code for code in present if code not in HS_CODE_TO_COLUMN]
    if unknown:
        raise ValueError(
            f"unknown HS classification code(s) in the data: {unknown}.\n"
            f"A new HS revision has appeared. Add it to HS_CODE_TO_COLUMN here, add "
            f"the year to HS_version in config.yaml, and add the matching column to "
            f"correspondence_FAO_HS.json."
        )

    missing_columns = {
        HS_CODE_TO_COLUMN[code]
        for code in present
        if HS_CODE_TO_COLUMN[code] not in correspondence.columns
    }
    if missing_columns:
        raise ValueError(
            f"correspondence_FAO_HS.json has no column(s) {sorted(missing_columns)}, "
            f"but the data uses the matching HS revision."
        )

    # Columns to carry over from the correspondence table (everything that is
    # not an HS code column).
    fao_columns = [c for c in correspondence.columns if not c.startswith("HS")]

    joined = [
        (
            uncomtrade.filter(pl.col("classificationCode") == code)
            .join(
                # One row per (FAO product, HS code): the table lists a product
                # once per revision, so without this the join fans out.
                correspondence.unique(subset=fao_columns + [column]),
                left_on="cmdCode",
                right_on=column,
                how="left",
            )
            .drop(cs.starts_with("HS"))
        )
        for code, column in ((c, HS_CODE_TO_COLUMN[c]) for c in present)
    ]

    return (
        pl.concat([df for df in joined if df.shape != (0, 0)], how="vertical_relaxed")
        .unique(uncomtrade.columns)
        # Rows whose HS code is not a forest product at all.
        .filter(pl.col("FAO Code Agg").is_not_null())
    )


def run(correspondence: pl.DataFrame, uncomtrade: pl.DataFrame) -> pl.DataFrame:
    merged = join_uncomtrade_fao(correspondence, uncomtrade)
    print(f"joined FAO codes: {merged.height:,} rows")
    return merged
