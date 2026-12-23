# CarMaze FastAPI pilot

FastAPI runs alongside Next.js on loopback. The browser still calls Next.js on port 3000.
The Python service reads SQLite or PostgreSQL through SQLAlchemy Core. Prisma owns schema changes and seeding.
No public traffic, credentials, or production data need to move for this trial.

## Run both services

Install Bun and uv. Start in the repository root with a new disposable database.
If Next.js is already running, reuse its absolute SQLite file path in the second terminal.

**Terminal 1 — Next.js**

```bash
bun install --frozen-lockfile
bun run db:generate
mkdir -p db
touch db/fastapi-pilot.db
export DATABASE_URL="file:$PWD/db/fastapi-pilot.db"
bun run db:deploy
bun run dev
```

Wait for the demo data to load. Run the next block from the repository root in a separate terminal.
Use an absolute path without the Prisma `file:` prefix.

**Terminal 2 — FastAPI**

```bash
export CARMAZE_SQLITE_PATH="$PWD/db/fastapi-pilot.db"
cd backend
uv sync --locked
uv run --locked uvicorn app.main:app --host 127.0.0.1 --port 8000
```

| FastAPI path | Expected result |
| --- | --- |
| [GET /health](http://127.0.0.1:8000/health) | The process responds even if SQLite is unavailable. |
| [GET /ready](http://127.0.0.1:8000/ready) | 200 if the catalogue schema is readable, otherwise 503. |
| [GET /api/supply/categories](http://127.0.0.1:8000/api/supply/categories) | Active categories ordered by sort order and name. Database errors return 503. |
| [Swagger UI](http://127.0.0.1:8000/docs) and [ReDoc](http://127.0.0.1:8000/redoc) | Explore the [OpenAPI schema](http://127.0.0.1:8000/openapi.json). |

## PostgreSQL mode

Configure exactly one database per process. For PostgreSQL, unset `CARMAZE_SQLITE_PATH` and
set `CARMAZE_POSTGRES_URL` to a PostgreSQL connection URL supplied through the environment.
Use a dedicated login with SELECT on `"ProductCategory"` and no write grants. The application
also defaults PostgreSQL transactions to read-only. Restart Uvicorn after changing settings.
The Next.js `DATABASE_URL` is deliberately ignored.

For a local trial, use a **new disposable cluster** with the Prisma PostgreSQL migration applied.
For example, with a local peer-authenticated role and a database named `carmaze_pilot`:

```bash
cd backend
unset CARMAZE_SQLITE_PATH
export CARMAZE_POSTGRES_URL="postgresql:///carmaze_pilot"
uv run --locked uvicorn app.main:app --host 127.0.0.1 --port 8000
```

There is no automatic SQLite import. Comparing results requires equivalent catalogue rows.

## Verify the migration

From `backend/`, run the checks below. SQLite uses temporary files. The PostgreSQL test skips unless
`TEST_POSTGRES_URL` points to a separate test database with the four fixture rows.
The [CI workflow](../.github/workflows/fastapi.yml) provisions PostgreSQL 16, applies the
Prisma baseline, and loads [fixtures](tests/catalogue.sql) and a [test login](tests/reader.sql).
Never run the fixture scripts on a shared cluster.

```bash
uv run --locked ruff format --check app tests
uv run --locked ruff check app tests
uv run --locked pytest -q
```

With both servers running, compare the complete JSON responses on the same demo database.
This checks the [Next.js handler](../src/app/api/supply/categories/route.ts) against the
[Python implementation](app/categories.py), including field names and list order.

```bash
uv run --locked python - <<'PY'
import json
from urllib.request import urlopen

def categories(port):
    with urlopen(f"http://127.0.0.1:{port}/api/supply/categories", timeout=20) as response:
        return json.load(response)

original = categories(3000)
assert original["categories"], "Expected seeded demo data"
assert original == categories(8000), "Category responses differ"
print(len(original["categories"]), "categories matched")
PY
```

## Before switching traffic

Keep the existing Next.js endpoint active until staging tests confirm response ordering,
error handling, and connection settings with pilot data. Keep a single migration
owner. Authentication, payments, uploads and scheduled work remain in Next.js.
Stopping Uvicorn with Ctrl+C ends this trial without changing the frontend.
