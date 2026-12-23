"""Read-only SQLAlchemy connections. Prisma owns the schema."""

import os
import sqlite3
from contextlib import contextmanager
from functools import cache
from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.engine import Engine, make_url
from sqlalchemy.exc import SQLAlchemyError


class DatabaseUnavailable(Exception):
    """Safe public failure for configuration, connection and query errors."""


@cache
def database_engine() -> Engine:
    postgres = os.getenv("CARMAZE_POSTGRES_URL")
    filename = os.getenv("CARMAZE_SQLITE_PATH")
    if bool(postgres) == bool(filename):
        raise DatabaseUnavailable()

    if postgres:
        try:
            url = make_url(postgres)
        except ValueError as exc:
            raise DatabaseUnavailable() from exc
        if url.drivername != "postgresql" or not url.database:
            raise DatabaseUnavailable()
        return create_engine(
            url.set(drivername="postgresql+psycopg"),
            connect_args={
                "connect_timeout": 3,
                "options": "-c default_transaction_read_only=on -c statement_timeout=5000",
            },
            pool_pre_ping=True,
        )

    if not filename or not Path(filename).is_absolute():
        raise DatabaseUnavailable()
    uri = Path(filename).as_uri() + "?mode=ro"
    return create_engine(
        "sqlite://",
        creator=lambda: sqlite3.connect(uri, uri=True, timeout=2),
    )


@contextmanager
def open_database():
    try:
        with database_engine().connect() as connection:
            yield connection
    except SQLAlchemyError as exc:
        raise DatabaseUnavailable() from exc
