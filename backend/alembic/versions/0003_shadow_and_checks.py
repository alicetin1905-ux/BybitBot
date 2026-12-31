"""outcome of every signal, and how well the estimated liquidation levels match reality"""
import sqlalchemy as sa

from alembic import op

revision = '0003'
down_revision = '0002'
branch_labels = None
depends_on = None


def pk():
    return sa.Column('id', sa.BigInteger().with_variant(sa.Integer(), 'sqlite'), autoincrement=True, nullable=False)


def upgrade() -> None:
    op.create_table('shadow_trades',
    sa.Column('symbol', sa.String(length=40), nullable=False),
    sa.Column('strategy', sa.String(length=24), nullable=False),
    sa.Column('side', sa.String(length=5), nullable=False),
    sa.Column('tf', sa.String(length=4), nullable=False),
    sa.Column('bar', sa.BigInteger(), nullable=False),
    sa.Column('entry', sa.Float(), nullable=False),
    sa.Column('stop', sa.Float(), nullable=False),
    sa.Column('score', sa.Float(), nullable=True),
    sa.Column('status', sa.String(length=24), nullable=False),
    sa.Column('ai_decision', sa.String(length=10), nullable=False),
    sa.Column('ai_confidence', sa.Float(), nullable=True),
    sa.Column('state', sa.String(length=10), nullable=False),
    sa.Column('r', sa.Float(), nullable=True),
    sa.Column('closed', sa.BigInteger(), nullable=True),
    sa.Column('reason', sa.String(length=40), nullable=False),
    sa.Column('ts', sa.DateTime(timezone=True), nullable=False),
    pk(), sa.PrimaryKeyConstraint('id'))
    op.create_index('ux_shadow_signal', 'shadow_trades', ['symbol', 'strategy', 'side', 'tf', 'bar'], unique=True)
    for c in ('bar', 'state', 'ts'):
        op.create_index(op.f(f'ix_shadow_trades_{c}'), 'shadow_trades', [c], unique=False)
    op.create_table('liquidation_checks',
    sa.Column('symbol', sa.String(length=40), nullable=False),
    sa.Column('side', sa.String(length=5), nullable=False),
    sa.Column('events', sa.Integer(), nullable=False),
    sa.Column('score', sa.Float(), nullable=False),
    sa.Column('ts', sa.DateTime(timezone=True), nullable=False),
    pk(), sa.PrimaryKeyConstraint('id'))
    op.create_index(op.f('ix_liquidation_checks_ts'), 'liquidation_checks', ['ts'], unique=False)


def downgrade() -> None:
    op.drop_table('liquidation_checks')
    op.drop_table('shadow_trades')
