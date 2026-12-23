"""Read-only access to the SQLite database owned by the local Next.js app."""

import os
import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path


@contextmanager
def open_database():
    filename = os.getenv("CARMAZE_SQLITE_PATH")
    if not filename or not Path(filename).is_absolute():
        raise sqlite3.OperationalError("An absolute CARMAZE_SQLITE_PATH is required")

    uri = Path(filename).as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True, timeout=2)) as db:
        db.row_factory = sqlite3.Row
        yield db
