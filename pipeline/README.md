# Rebuilding the map's data

This folder turns UN Comtrade records into `data/flows.js`, the payload the map
draws. Use it to **add a new year of trade** or **add a new product**.

### You probably don't need this

`data/flows.js` and `data/prepared-trade-data.parquet.gzip` are committed. A
fresh clone opens `index.html` and works — no Python, no API key, nothing to
install. This folder exists only to *update* that data, which is a once-a-year
job at most.

---

## Setup

**Python 3.10 or newer**, plus the dependencies:

```zsh
python3 -m pip install -r requirements.txt
```

**A UN Comtrade API key**, needed only when you re-download. Register free at
<https://comtradeplus.un.org/>, then save it once:

```zsh
echo 'comtrade_apikey=YOUR_KEY_HERE' >> .env
```

`.env` is gitignored — the key never leaves your machine. Never paste it into
`config.yaml` or any file that gets committed.

---

## The two commands

Run both from the **repository root**, not from inside `pipeline/`.

```zsh
python3 pipeline/build_data.py              # rebuild from the download you already have
python3 pipeline/build_data.py --refresh    # download from Comtrade first, then rebuild
```

`--refresh` is slow (hundreds of API requests, tens of minutes) and needs the
key. Without it, the pipeline reuses the cached download in `data/interim/` and
finishes in about a minute.

---

## Adding a new year

UN Comtrade publishes a year in full roughly 6–18 months after it ends. **Wait
until it is genuinely complete** — a half-reported year looks like a trade
collapse on the map, which is a real risk here given that the map's headline
story *is* a collapse.

1. Edit `pipeline/config.yaml`:

   ```yaml
   years:
     first: 1996
     last: 2024      # was 2023
   ```

2. Re-download and rebuild:

   ```zsh
   python3 pipeline/build_data.py --refresh
   ```

3. Open `index.html`, drag the year slider to the end, and check the new year
   looks like a year and not like a cliff.

4. Commit the two regenerated files:

   ```zsh
   git add data/flows.js data/prepared-trade-data.parquet.gzip
   git commit -m "data: add 2024"
   git push
   ```

GitHub Pages redeploys on push; the live map updates in a minute or two.

---

## Adding a new product

The correspondence table covers **all fourteen FAO divisions**, so this is a
config change — no new data file, no code.

1. Pick the division from the table in `config.yaml` (it lists all fourteen with
   their codes). Say veneer sheets, division `06`, codes `061` and `062`.

2. Add it to **both** lists — they are different things:

   ```yaml
   # 3-digit codes: what gets DOWNLOADED
   fao_divisions: ['012', '051', '052', '053', '071', ..., '077', '061', '062']

   # 2-digit codes: what the map's product menu SHOWS
   fao_divisions_agg: ['01', '05', '07', '06']
   ```

3. Rebuild with `--refresh`. A new division means new HS codes, so the data
   genuinely has to be re-fetched.

4. Check `data/flows.js` hasn't grown unreasonably before committing. Divisions
   11, 13 and 14 are large (60–80 HS codes each) and will make a much heavier
   payload than 01/05/07 do.

The product menu builds itself from whatever is in the payload, and the label
comes from `scripts/prepare_data.py` (all fourteen divisions are already named
there). Nothing else to edit.

---

## What runs, in order

| # | Stage | Writes | Committed? |
|---|---|---|---|
| 1 | `fetch_uncomtrade.py` — download, revision by revision | `data/interim/uncomtrade_raw.parquet.gzip` | no |
| 2 | `join_fao_code.py` — attach FAO product codes to HS codes | `data/interim/merged.parquet.gzip` | no |
| 3 | `filter_data.py` — drop aggregates and tiny flows, sum to division | `data/interim/filtered.parquet.gzip` | no |
| 4 | `mirror_flows.py` — pair each flow's two reports | `data/interim/mirror_flows.parquet.gzip` | no |
| 5 | `build_data.py` — keep the top flows per division-year | `data/prepared-trade-data.parquet.gzip` | **yes** |
| 6 | `scripts/prepare_data.py` — write the browser payload | `data/flows.js` | **yes** |

Stage 1 runs only with `--refresh`. Stages 2–6 always run — they are fast, and
there is no dependency tracking to get stale.

Everything in `data/interim/` is gitignored. It is roughly 100 MB; delete it any
time, at the cost of needing `--refresh` on the next run.

---

## Reproducibility

Running the pipeline twice on the same input produces **byte-identical**
`data/flows.js` and `data/prepared-trade-data.parquet.gzip`. That is deliberate
and slightly hard-won: polars sums in parallel, float addition is not
associative, and the resulting last-bit differences were enough to flip a handful
of rounded values on every run and churn the whole 1.9 MB payload in git.
Rounding to whole kilograms and dollars immediately before aggregation fixes it
(see the comment in `filter_data.py`).

So a `git diff` on `data/flows.js` after a rebuild shows real data changes only.
If you see a diff you did not expect, something actually changed.

---

## When it goes wrong

**`no local download at data/interim/…`**
You ran without `--refresh` and there is no cached download. Run with
`--refresh`, or restore `data/interim/`.

**`--refresh needs a UN Comtrade API key`**
See Setup. Check `.env` is in the repository root and reads
`comtrade_apikey=...` with no quotes or spaces around `=`.

**`the download does not match the request: years absent: [2024]`**
Comtrade has not published that year yet, or your quota ran out mid-download.
Lower `years.last`, or wait and retry. Nothing was written, so nothing is
corrupted.

**`unknown HS classification code(s) in the data: ['H7']`**
A new Harmonized System revision has appeared. Three edits, all required:
add the year to `HS_version` in `config.yaml`, add the matching `"HS 2027"`
column to `correspondence_FAO_HS.json`, and add the `H7` entry to
`HS_CODE_TO_COLUMN` in `join_fao_code.py`.

**`no rows survived filtering`**
Usually `fao_divisions` and `fao_divisions_agg` disagree — you downloaded one
product and asked the map to show another. They are 3-digit and 2-digit codes
respectively; check both against the table in `config.yaml`.

**`no rows in the correspondence table match fao_divisions=…`**
You put 2-digit codes in `fao_divisions`. It wants the 3-digit ones.

---

## Where this came from

Stages 1–4 are adapted from the Snakemake workflow in the paper repository,
[trade_network_analysis](https://github.com/vlmathieu/trade_network_analysis) —
one module per original script, so each stays diffable against its source if the
upstream pipeline changes. Deliberately **not** carried over: World Bank
deflation, EU aggregation, edge-list pickles, the network metrics, and Snakemake
itself. None of them feed the map, and a five-stage linear chain does not need a
workflow engine.

Each module's docstring records exactly what changed from its original. The
numbers reconcile: rebuilt from the same raw download, the payload reproduces
the committed one flow for flow, with value differences of at most 5 kg or 5 USD
on values in the millions (the rounding above) and a grand total 1.75e-12 apart.

`correspondence_FAO_HS.json` is the output of a 1300-line generator script in the
paper repository. It takes no inputs and is fully deterministic, so the result is
carried here as data and the generator is not.
