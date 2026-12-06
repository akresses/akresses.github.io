# akresses.github.io

Stage 1 conference contact page for Andrew Kresses (static site on GitHub Pages + Google Apps Script backend).

- Owner setup: [docs/SETUP.md](docs/SETUP.md)
- Architecture, limits, decisions, how to change things: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Configurable values: `site.config.json` → `python3 tools/apply-config.py`
- Tests: `bash tools/run-local-tests.sh` (needs Node, Python 3, Google Chrome, the `playwright` npm package)

Not published: `apps-script/`, `docs/`, `tools/`, `site.config.json` (see `_config.yml`).
