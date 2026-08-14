# CLAUDE.md
Design rationale lives in README.md — read it before changing rendering.
Decision history: docs/DECISIONS.md. Valorisation plan: docs/VALORISATION.md.

- config.js holds every tunable. Change values there, not in app.js.
- Data flow: pipeline/ → data/prepared-trade-data.parquet.gzip
  → scripts/prepare_data.py → data/flows.js → the page.
- flows.js is committed. A fresh clone runs with no Python and no API key.
- No build step, no bundler, relative paths only — it must keep working
  from file:// and from GitHub Pages.
- Upstream source: trade_network_analysis (the paper repo). Numbers must
  reconcile with results/network_analysis/country_lvl/.
