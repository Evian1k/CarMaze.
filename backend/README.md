# CarMaze FastAPI pilot

FastAPI runs alongside Next.js on loopback. The browser still calls Next.js on port 3000.
The Python service can only read a local SQLite file. Prisma owns schema changes and seeding.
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

## Verify the migration

From `backend/`, run the same checks as CI. Tests use temporary files and require no running server.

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

Keep the existing Next.js endpoint active until the PostgreSQL implementation is tested
against migrated fixtures, including error responses and ordering. Keep a single migration
owner. Authentication, payments, uploads and scheduled work remain in Next.js.
Stopping Uvicorn with Ctrl+C ends this trial without changing the frontend.
