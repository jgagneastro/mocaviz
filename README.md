# MOCAviz

MOCAviz contains the interactive visualization tools for the MOCA database.
The maintained Flask application is the production site. The former Dash
application is retained only as an unsupported archive under
`deprecated/dash/` and is never imported by the production entry point.

## Repository layout

- `app.py`: production WSGI entry point used by Passenger.
- `mocaviz/`: maintained Flask application package, static pages, and APIs.
- `bd_colors_fast/`: compatibility launcher for older local automation; it
  delegates to `mocaviz/` and contains no maintained application code.
- `sql/`: manually reviewed database indexes, schema changes, staging scripts,
  and views, grouped by purpose.
- `scripts/`: maintenance, browser-probe, and benchmark helpers.
- `tests/`: production regression tests.
- `deprecated/dash/`: retired Dash entry point, pages, assets, and helpers.

Production pages use canonical root-level URLs such as `/bd-colors`. Existing
`/js/...` bookmarks and API clients remain supported by mounting the same Flask
application at `/js`. Deprecated Dash-only URLs redirect to maintained
replacements where one exists; they do not start or import the Dash archive.

## Run locally

Create and activate a virtual environment, then install the production
dependencies:

```bash
python -m venv mocaviz-env
source mocaviz-env/bin/activate
pip install -r requirements.txt
```

Start the production entry point:

```bash
python app.py
```

Then open `http://127.0.0.1:8050/`. The local server uses the production WSGI entry point.

MOCAviz is tested with Python 3.11+.

## Bilingual directory and collaborator access

The production entry point loads the directory and tools at both `/` and `/js/`.
Use `?lang=fr` for French and `?mode=full` for advanced controls.

Sign in at [MOCAdb](https://mocadb.ca/en/profile) in the same browser.
Both simplified and full views then use collaborator data. The directory
includes GNIRS and Legacy RV. Signing out of MOCAdb revokes the linked session.
Guests use the public catalogue. The separate HTTP login at `/team/` remains
available to clients that use it independently.

The website sets a sign-in hint and binds a digest of a separate, host-only
MOCAviz cookie. MOCAviz checks the binding against the live website session
before reading data or serving cached results. The website session grants
read-only collaborator access. It cannot grant management privileges.

For deployment, the MOCAviz service account reads its collaborator password
from `~/.config/mocaviz/collaborator-password` (mode 0600, parent 0700) outside
the web root, or from `MOCAVIZ_COLLABORATOR_PASSWORD`. Update the private
setting when rotating that account. Keep the default account public and
credentials out of Git, links, logs and browser storage.

## SPHEREx autotype and visual quality review

The /spherex-autotype and /spherex-review pages support SPIFF, SPIFFStacker and
SUBLIMEaperture spectra directly from MOCAdb. A linked website session opens the review in read-only mode.
Other users can sign in separately. Database changes require management access.
Figures render in the browser without server file output. See [usage, security and deployment
instructions](docs/spherex-review.md), including the proxy logging/buffering
settings needed to retain the no-file-write contract in production.

## Batch spectral-typing chi-squared exports

`scripts/batch_spectral_typing_chi2.py` processes a CSV, TSV, or
one-value-per-line list of `moca_oid` values without opening browser tabs. It
resolves each object to its spectra, requests compact spectral-typing results,
and writes:

- by default, one chi-squared CSV per comparison under `chi2/`;
- `combined_chi2.csv` containing every successful result;
- an append-only `manifest.csv` with successes, missing spectra, and errors;
- `run_config.json`, which prevents incompatible processing settings from
  being mixed in one output directory.

An input file may be as simple as:

```csv
moca_oid
602
10995
```

Run the private-database batch with:

```bash
python scripts/batch_spectral_typing_chi2.py moca_oids.csv \
  --user collaborators \
  --dbase mocadb_private_tables \
  --output-dir student_chi2
```

Add `--combined-only` (or its alias `--no-individual-csvs`) to keep the
chi-squared result rows only in `combined_chi2.csv` and avoid creating the
per-comparison `chi2/*.csv` files:

```bash
python scripts/batch_spectral_typing_chi2.py moca_oids.csv \
  --user collaborators \
  --dbase mocadb_private_tables \
  --output-dir student_chi2 \
  --combined-only
```

The manifest and run configuration are still retained. In combined-only mode,
automatic resume checks completed targets in `combined_chi2.csv` directly.

The command prompts for the password. For unattended execution, set
`MOCAVIZ_PASSWORD` in the environment; do not put the password in a command,
URL, or input file. The default `--spectrum-policy all` produces a separate
CSV for every spectrum belonging to an object. Use `--spectrum-policy
composite` to type all spectra from one object together, or
`--spectrum-policy first` to explicitly select its lowest numbered
`moca_specid`. Composite comparisons normally accept at most eight spectra.
To type only explicitly selected spectra, bypassing the other spectra attached
to their objects, repeat `--specid` (or `--spec-id`):

```bash
python scripts/batch_spectral_typing_chi2.py \
  --specid 1195448 \
  --specid 1195502 \
  --user collaborators \
  --dbase mocadb_private_tables \
  --output-dir selected_spectra_chi2
```

Explicit spectrum IDs are always typed individually and are not affected by
`--spectrum-policy`. They may be combined in one run with an input object-ID
file or repeated `--oid` options.

A spectrum-ID file can contain a `moca_specid`, `specid`, or `spec_id` column:

```csv
moca_specid
1195448
1195502
```

Run it with:

```bash
python scripts/batch_spectral_typing_chi2.py \
  --specid-csv selected_specids.csv \
  --user collaborators \
  --dbase mocadb_private_tables \
  --output-dir selected_spectra_chi2
```

CSV, TSV, and one-ID-per-line files are accepted. Use `--specid-column NAME`
when the relevant column has a custom name. Values from the file and repeated
`--specid` arguments are combined and de-duplicated.
When `mocadb_private_tables` is requested, both search and comparison
responses must explicitly confirm private-database access. The command stops
without writing incomplete public-grid results if credentials were not
accepted or if the deployed server does not support the authentication
headers.

Successful outputs are skipped automatically when the command is rerun.
Transient failures are retried, and failed comparisons remain eligible on the
next run. Start with the default single worker; use `--workers 2` only when
the server has capacity. See every processing and recovery option with:

```bash
python scripts/batch_spectral_typing_chi2.py --help
```

## Private reduction comparison

`/spectrum-compare` provides the reduction-versus-legacy reviewer without adding
it to the public visualization menu. It requires credentials supplied by the
user, uses read-only database transactions, and renders/smooths spectra in the
browser without creating server-side files. See [access and deployment
instructions](docs/spectrum-compare.md), including the recommended URL-fragment
login, direct MOCAdb connection, and optional local MariaDB socket configuration.

## Test

Run the unit suite from the repository root:

```bash
python -m unittest discover -s tests -v
```

For rendered-page checks, use `scripts/chromium_probe.mjs` as documented in
`AGENTS.md`.
