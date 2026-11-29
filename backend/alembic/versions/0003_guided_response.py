"""Store guided response state alongside each existing workspace."""
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql
from alembic import op

revision = "0003_guided_response"
down_revision = "0002_tradister_eu_and_amounts"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("tender_workspaces", sa.Column("response_workflow", postgresql.JSONB(),
                                                  nullable=False, server_default=sa.text("'{}'::jsonb")))


def downgrade():
    op.drop_column("tender_workspaces", "response_workflow")
