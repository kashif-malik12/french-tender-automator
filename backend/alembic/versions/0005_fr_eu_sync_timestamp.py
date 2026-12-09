"""Track the last successful refresh of France and EU tenders."""

import sqlalchemy as sa
from alembic import op

revision = "0005_fr_eu_sync_timestamp"
down_revision = "0004_tender_ai_enrich"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "company_profiles", sa.Column("last_fr_eu_sync_at", sa.DateTime(timezone=True), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("company_profiles", "last_fr_eu_sync_at")
