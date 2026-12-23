import os
import sqlite3
from contextlib import closing
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import DBAPIError

from app.database import database_engine
from app.main import app

client = TestClient(app)
CATEGORIES = "/api/supply/categories"


@pytest.fixture(autouse=True)
def isolated_settings(monkeypatch):
    monkeypatch.delenv("CARMAZE_POSTGRES_URL", raising=False)
    monkeypatch.delenv("CARMAZE_SQLITE_PATH", raising=False)
    yield
    if database_engine.cache_info().currsize:
        database_engine().dispose()
        database_engine.cache_clear()


@pytest.fixture
def database(tmp_path, monkeypatch):
    path = tmp_path / "demo #1.db"
    monkeypatch.setenv("CARMAZE_SQLITE_PATH", str(path))
    return path


def test_missing_database_is_not_created(database):
    assert client.get("/health").status_code == 200
    for endpoint in ("/ready", CATEGORIES):
        response = client.get(endpoint)
        assert response.status_code == 503
        assert response.json() == {"detail": "Database unavailable"}
    assert not database.exists()


def test_unconfigured_database(monkeypatch):
    monkeypatch.delenv("CARMAZE_SQLITE_PATH", raising=False)
    assert client.get("/ready").status_code == 503


def test_database_without_migrations_is_not_ready(database):
    database.touch()
    assert client.get("/ready").status_code == 503


def test_public_categories(database):
    with closing(sqlite3.connect(database)) as db:
        db.executescript("""
            CREATE TABLE ProductCategory (
                id TEXT, slug TEXT, name TEXT, parentSlug TEXT, sortOrder INTEGER, active INTEGER
            );
        """)
        assert client.get("/ready").status_code == 200
        assert client.get(CATEGORIES).json() == {"categories": []}
        db.executescript(Path(__file__).with_name("catalogue.sql").read_text())
    assert_catalogue()


@pytest.mark.parametrize(
    "url", ["invalid", "sqlite:///unexpected.db", "postgresql://host:bad/db"]
)
def test_invalid_url(monkeypatch, url):
    monkeypatch.setenv("CARMAZE_POSTGRES_URL", url)
    assert client.get("/ready").status_code == 503


def test_conflicting_settings(database, monkeypatch):
    monkeypatch.setenv("CARMAZE_POSTGRES_URL", "postgresql://localhost/test")
    assert client.get("/ready").status_code == 503


def test_postgres_catalogue(monkeypatch):
    url = os.getenv("TEST_POSTGRES_URL")
    if not url:
        pytest.skip("Set TEST_POSTGRES_URL to the migrated test fixture database")
    monkeypatch.setenv("CARMAZE_POSTGRES_URL", url)
    assert client.get("/ready").status_code == 200
    assert_catalogue()


def assert_catalogue():
    assert client.get(CATEGORIES).json() == {
        "categories": [
            {"slug": "wheels", "name": "Wheels", "parentSlug": None, "sortOrder": 1},
            {"slug": "rims", "name": "Rims", "parentSlug": "wheels", "sortOrder": 2},
            {"slug": "tyres", "name": "Tyres", "parentSlug": "wheels", "sortOrder": 2},
        ]
    }
    with (
        database_engine().connect() as db,
        pytest.raises(DBAPIError, match="readonly|read-only|permission denied"),
    ):
        db.exec_driver_sql('DELETE FROM "ProductCategory" WHERE 1 = 0')
