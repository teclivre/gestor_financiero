"""Migrações idempotentes para o SQLite da Fase 2.

Roda ALTER TABLE / CREATE TABLE apenas se o objeto ainda não existir,
garantindo que bancos já criados na Fase 1 sejam evoluídos sem apagar dados.
"""
from sqlalchemy import inspect, text
from .database import engine


def _column_exists(inspector, table: str, column: str) -> bool:
    return any(col["name"] == column for col in inspector.get_columns(table))


def _table_exists(inspector, table: str) -> bool:
    return table in inspector.get_table_names()


def run_migrations():
    inspector = inspect(engine)

    # ------------------------------------------------------------------
    # 1. Transações: colunas de parcelamento (se não existirem)
    # ------------------------------------------------------------------
    if _table_exists(inspector, "transactions"):
        with engine.begin() as conn:
            if not _column_exists(inspector, "transactions", "installment_group_id"):
                conn.execute(
                    text(
                        "ALTER TABLE transactions "
                        "ADD COLUMN installment_group_id INTEGER"
                    )
                )
            if not _column_exists(inspector, "transactions", "installment_number"):
                conn.execute(
                    text("ALTER TABLE transactions ADD COLUMN installment_number INTEGER")
                )
            if not _column_exists(inspector, "transactions", "total_installments"):
                conn.execute(
                    text("ALTER TABLE transactions ADD COLUMN total_installments INTEGER")
                )

    # ------------------------------------------------------------------
    # 2. Tabela installment_groups (grupos de parcelamento)
    # ------------------------------------------------------------------
    if not _table_exists(inspector, "installment_groups"):
        with engine.begin() as conn:
            conn.execute(
                text(
                    """
                    CREATE TABLE installment_groups (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        description VARCHAR(200) NOT NULL,
                        card_id INTEGER NOT NULL REFERENCES credit_cards(id),
                        total_installments INTEGER NOT NULL,
                        first_due_date DATE NOT NULL,
                        total_amount NUMERIC(12, 2) NOT NULL,
                        is_active INTEGER DEFAULT 1,
                        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
                    )
                    """
                )
            )

    # ------------------------------------------------------------------
    # 3. Tabela budgets (orçamento mensal por categoria / envelopes)
    # ------------------------------------------------------------------
    if not _table_exists(inspector, "budgets"):
        with engine.begin() as conn:
            conn.execute(
                text(
                    """
                    CREATE TABLE budgets (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        category_id INTEGER NOT NULL REFERENCES categories(id),
                        month VARCHAR(7) NOT NULL,  -- YYYY-MM
                        limit_amount NUMERIC(12, 2) NOT NULL,
                        alert_pct INTEGER NOT NULL DEFAULT 80,
                        is_active INTEGER DEFAULT 1,
                        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                        UNIQUE(category_id, month)
                    )
                    """
                )
            )

    # Índice único para orçamento (caso a tabela já exista sem a constraint)
    if _table_exists(inspector, "budgets"):
        with engine.begin() as conn:
            try:
                conn.execute(
                    text(
                        "CREATE UNIQUE INDEX IF NOT EXISTS ux_budgets_category_month "
                        "ON budgets(category_id, month)"
                    )
                )
            except Exception:
                # SQLite pode não suportar CREATE INDEX IF NOT EXISTS em versões antigas
                pass
