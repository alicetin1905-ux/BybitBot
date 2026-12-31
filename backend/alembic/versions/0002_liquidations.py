"""liquidations reported by the exchange, for display"""
import sqlalchemy as sa

from alembic import op

revision = '0002'
down_revision = '0001'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table('liquidations',
    sa.Column('symbol', sa.String(length=40), nullable=False),
    sa.Column('side', sa.String(length=5), nullable=False),
    sa.Column('price', sa.Float(), nullable=False),
    sa.Column('usdt', sa.Float(), nullable=False),
    sa.Column('ts', sa.DateTime(timezone=True), nullable=False),
    sa.Column('id', sa.BigInteger().with_variant(sa.Integer(), 'sqlite'), autoincrement=True, nullable=False),
    sa.PrimaryKeyConstraint('id'))
    op.create_index(op.f('ix_liquidations_ts'), 'liquidations', ['ts'], unique=False)


def downgrade() -> None:
    op.drop_index(op.f('ix_liquidations_ts'), table_name='liquidations')
    op.drop_table('liquidations')
