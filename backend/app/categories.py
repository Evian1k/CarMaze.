"""Public catalogue contract shared with src/app/api/supply/categories/route.ts."""

from pydantic import BaseModel
from sqlalchemy import Boolean, Integer, String, column, select, table

from .database import open_database


class Category(BaseModel):
    slug: str
    name: str
    parentSlug: str | None
    sortOrder: int


class Categories(BaseModel):
    categories: list[Category]


# Only the columns used by this public endpoint. No schema creation or writes.
catalogue = table(
    "ProductCategory",
    column("slug", String),
    column("name", String),
    column("parentSlug", String),
    column("sortOrder", Integer),
    column("active", Boolean),
)
fields = catalogue.c
active_categories = (
    select(fields.slug, fields.name, fields.parentSlug, fields.sortOrder)
    .where(fields.active.is_(True))
    .order_by(fields.sortOrder, fields.name)
)


def list_categories() -> Categories:
    with open_database() as db:
        rows = db.execute(active_categories).mappings()
        return Categories(categories=[Category(**row) for row in rows])
