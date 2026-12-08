"""Add cached translations and AI summary columns to tender_notices."""
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql
from alembic import op

revision = "0004_tender_ai_enrich"
down_revision = "0003_guided_response"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "tender_notices",
        sa.Column(
            "translations",
            postgresql.JSONB(),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
    )
    op.add_column(
        "tender_notices",
        sa.Column(
            "ai_summary",
            postgresql.JSONB(),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
    )


def downgrade():
    op.drop_column("tender_notices", "ai_summary")
    op.drop_column("tender_notices", "translations")
