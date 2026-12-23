import sqlite3
from contextlib import closing

import pytest
from fastapi.testclient import TestClient

from app.database import open_database
from app.main import app

client = TestClient(app)
CATEGORIES = "/api/supply/categories"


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
                slug TEXT, name TEXT, parentSlug TEXT, sortOrder INTEGER, active INTEGER
            );
        """)
        assert client.get("/ready").status_code == 200
        assert client.get(CATEGORIES).json() == {"categories": []}
        db.executescript("""
            INSERT INTO ProductCategory VALUES
                ('hidden', 'Hidden', NULL, 0, 0),
                ('tyres', 'Tyres', 'wheels', 2, 1),
                ('wheels', 'Wheels', NULL, 1, 1),
                ('rims', 'Rims', 'wheels', 2, 1);
        """)

    assert client.get(CATEGORIES).json() == {
        "categories": [
            {"slug": "wheels", "name": "Wheels", "parentSlug": None, "sortOrder": 1},
            {"slug": "rims", "name": "Rims", "parentSlug": "wheels", "sortOrder": 2},
            {"slug": "tyres", "name": "Tyres", "parentSlug": "wheels", "sortOrder": 2},
        ]
    }
    with (
        open_database() as db,
        pytest.raises(sqlite3.OperationalError, match="readonly"),
    ):
        db.execute("DELETE FROM ProductCategory")
