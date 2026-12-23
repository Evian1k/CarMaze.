from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from .categories import Categories, active_categories, list_categories
from .database import DatabaseUnavailable, open_database

app = FastAPI(title="CarMaze API", version="0.1.0")


@app.exception_handler(DatabaseUnavailable)
async def database_unavailable(request: Request, exc: DatabaseUnavailable):
    return JSONResponse(status_code=503, content={"detail": "Database unavailable"})


@app.get("/health")
def health():
    """Process liveness, independent of database availability."""
    return {"status": "ok"}


@app.get("/ready", responses={503: {"description": "Catalogue unavailable"}})
def ready():
    """Require the table and columns used by this service, even for an empty catalogue."""
    with open_database() as db:
        db.execute(active_categories.limit(0))
    return {"status": "ready"}


@app.get(
    "/api/supply/categories", responses={503: {"description": "Catalogue unavailable"}}
)
def categories() -> Categories:
    return list_categories()
