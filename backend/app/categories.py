"""Public catalogue contract shared with src/app/api/supply/categories/route.ts."""

from pydantic import BaseModel

from .database import open_database


class Category(BaseModel):
    slug: str
    name: str
    parentSlug: str | None
    sortOrder: int


class Categories(BaseModel):
    categories: list[Category]


def list_categories() -> Categories:
    with open_database() as db:
        rows = db.execute("""
            SELECT slug, name, parentSlug, sortOrder
            FROM ProductCategory
            WHERE active = 1
            ORDER BY sortOrder, name
        """)
        return Categories(categories=[Category(**row) for row in rows])
