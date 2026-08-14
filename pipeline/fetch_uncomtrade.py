"""Stage 1 — download UN Comtrade forest-products data. The only stage needing an API key.

Adapted from `workflow/scripts/get_uncomtrade_data.py` in the paper repository
(trade_network_analysis). Changes from that original:

  * takes plain arguments instead of Snakemake's injected `snakemake` object;
  * years are given as first/last INCLUSIVE (the original used an exclusive stop);
  * a failed download check raises instead of logging and writing nothing.

Comtrade reports each year under whichever HS revision was current at the time,
and the HS code for a given product changes between revisions. So the download
is split by revision: for each block of years sharing a revision, request that
revision's codes.
"""

from __future__ import annotations

import comtradeapicall
import polars as pl
import polars.selectors as cs
from tqdm import tqdm


class DownloadCheckFailed(RuntimeError):
    """The data that came back does not match what was asked for."""


def chunks(lst: list, n: int):
    """Yield successive n-sized chunks from a list."""
    for i in range(0, len(lst), n):
        yield lst[i : i + n]


def get_uncomtrade(apikey: str, year: str, cmd: str, flow: str):
    """One Comtrade request. `year`, `cmd` and `flow` are comma-separated strings."""
    return comtradeapicall.getFinalData(
        apikey,
        typeCode="C",  # goods, not services
        freqCode="A",  # annual
        clCode="HS",
        period=year,
        reporterCode=None,  # every reporter
        cmdCode=cmd,
        flowCode=flow,
        partnerCode=None,  # every partner
        partner2Code=None,
        customsCode=None,
        motCode=None,
        format_output="JSON",
        breakdownMode="classic",
        includeDesc=True,
    )


def get_uncomtrade_bulk(apikey: str, years: list, cmd_codes: list, flow_codes: list):
    """Download one HS-revision block, in batches of 5 years × 3 commodities.

    The batch sizes are what the API tolerates; larger requests get truncated
    server-side without an error.
    """
    batches = [
        pl.from_pandas(
            get_uncomtrade(
                str(apikey),
                ",".join(str(_) for _ in years_batch),
                ",".join(str(_) for _ in cmd_batch),
                ",".join(str(_) for _ in flow_codes),
            )
        )
        for years_batch in chunks(years, 5)
        for cmd_batch in chunks(cmd_codes, 3)
    ]

    return pl.concat(
        [df for df in batches if df.shape != (0, 0)], how="vertical_relaxed"
    )


def process_param(
    first: int,
    last: int,
    hs_versions: list,
    correspondence: pl.DataFrame,
    fao_divisions: list,
):
    """Pair each block of years with the HS codes valid over that block.

    Returns a list of (years, codes) tuples — one per HS revision in force
    during the period.
    """
    # Revisions that were ever current during the period. The `- 1` steps back
    # to the revision already in force when the period opened.
    versions_keep = hs_versions[
        next(i for i, y in enumerate(hs_versions) if y > first) - 1 :
    ]

    # Year boundaries: every revision change, plus the ends of the period.
    stop = last + 1
    break_years = sorted({y for y in hs_versions + [first, stop] if first <= y <= stop})
    year_blocks = [
        list(range(break_years[i], break_years[i + 1]))
        for i in range(len(break_years) - 1)
    ]

    selected = correspondence.filter(pl.col("FAO Code").is_in(fao_divisions))
    if selected.height == 0:
        raise ValueError(
            f"no rows in the correspondence table match fao_divisions={fao_divisions}. "
            f"Those are 3-digit 'FAO Code' values — see the table in pipeline/config.yaml."
        )

    code_blocks = []
    for version in versions_keep:
        column = selected.select(cs.contains(str(version)))
        codes = column.to_series().drop_nulls().unique().to_list()
        codes = sorted(c for c in codes if str(c).strip())
        if not codes:
            raise ValueError(
                f"no HS codes for revision {version} under the selected divisions. "
                f"Does correspondence_FAO_HS.json have an 'HS {version}' column?"
            )
        code_blocks.append(codes)

    if len(year_blocks) != len(code_blocks):
        raise ValueError(
            f"{len(year_blocks)} year blocks but {len(code_blocks)} HS revisions. "
            f"years.first/last and HS_version in config.yaml disagree."
        )

    return list(zip(year_blocks, code_blocks))


def run(
    apikey: str,
    first: int,
    last: int,
    hs_versions: list,
    correspondence: pl.DataFrame,
    flow_codes: list,
    fao_divisions: list,
) -> pl.DataFrame:
    """Download the whole period and check it against what was requested."""
    plan = process_param(first, last, hs_versions, correspondence, fao_divisions)

    total_requests = sum(
        len(list(chunks(years, 5))) * len(list(chunks(codes, 3))) for years, codes in plan
    )
    print(
        f"downloading {last - first + 1} years, {len(plan)} HS revisions, "
        f"~{total_requests} API requests — this takes a while"
    )

    batches = [
        get_uncomtrade_bulk(apikey, years, codes, flow_codes)
        for years, codes in tqdm(plan, desc="HS revisions")
    ]
    data = pl.concat([df for df in batches if df.shape != (0, 0)], how="vertical_relaxed")

    # What came back must cover what was asked for. Comtrade returns HTTP 200
    # with partial or empty payloads when a request is malformed or the quota is
    # exhausted, so silence is not evidence of success.
    want_years = {str(y) for years, _ in plan for y in years}
    want_codes = {str(c) for _, codes in plan for c in codes}
    want_flows = {str(f) for f in flow_codes}

    got_years = {str(v) for v in data["period"].unique()}
    got_codes = {str(v) for v in data["cmdCode"].unique()}
    got_flows = {str(v) for v in data["flowCode"].unique()}

    problems = []
    if want_years - got_years:
        problems.append(f"years absent: {sorted(want_years - got_years)}")
    if want_flows - got_flows:
        problems.append(f"flow codes absent: {sorted(want_flows - got_flows)}")

    if problems:
        raise DownloadCheckFailed(
            "the download does not match the request:\n  "
            + "\n  ".join(problems)
            + "\n\nCommon causes: API quota exhausted, or a year Comtrade has not "
            "published yet (lower years.last). Nothing was written."
        )

    # A missing HS code is not fatal — a code can legitimately see no trade
    # anywhere in a revision block — but it is worth knowing about, because it
    # also happens when a code is wrong in the correspondence table.
    if want_codes - got_codes:
        missing = sorted(want_codes - got_codes)
        print(
            f"note: {len(missing)} requested HS code(s) returned no rows: "
            f"{', '.join(missing[:10])}{' …' if len(missing) > 10 else ''}"
        )

    print(f"downloaded {data.height:,} rows, {len(got_years)} years")
    return data
