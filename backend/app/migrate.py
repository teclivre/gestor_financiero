"""Migrações idempotentes para o SQLite (Fases 1, 2 e 3).

Roda ALTER TABLE / CREATE TABLE apenas se o objeto ainda não existir,
garantindo que bancos já criados sejam evoluídos sem apagar dados.
"""
from sqlalchemy import inspect, text
from .database import engine


def _column_exists(inspector, table: str, column: str) -> bool:
    return any(col["name"] == column for col in inspector.get_columns(table))


def _table_exists(inspector, table: str) -> bool:
    return table in inspector.get_table_names()


def run_migrations():
    inspector = inspect(engine)

    # =========================================================================
    # FASE 1 / 2: Transações - colunas de parcelamento
    # =========================================================================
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

            # FASE 3: campos de reembolso em transações
            if not _column_exists(inspector, "transactions", "is_reimbursable"):
                conn.execute(
                    text(
                        "ALTER TABLE transactions "
                        "ADD COLUMN is_reimbursable INTEGER DEFAULT 0"
                    )
                )
            if not _column_exists(inspector, "transactions", "reimbursement_person"):
                conn.execute(
                    text(
                        "ALTER TABLE transactions "
                        "ADD COLUMN reimbursement_person VARCHAR(120)"
                    )
                )
            if not _column_exists(inspector, "transactions", "reimbursement_status"):
                conn.execute(
                    text(
                        "ALTER TABLE transactions "
                        "ADD COLUMN reimbursement_status VARCHAR(20) DEFAULT 'none'"
                    )
                )
            if not _column_exists(inspector, "transactions", "reimbursed_at"):
                conn.execute(
                    text("ALTER TABLE transactions ADD COLUMN reimbursed_at DATETIME")
                )

    # =========================================================================
    # FASE 2: Tabela installment_groups
    # =========================================================================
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

    # =========================================================================
    # FASE 2: Tabela budgets
    # =========================================================================
    if not _table_exists(inspector, "budgets"):
        with engine.begin() as conn:
            conn.execute(
                text(
                    """
                    CREATE TABLE budgets (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        category_id INTEGER NOT NULL REFERENCES categories(id),
                        month VARCHAR(7) NOT NULL,
                        limit_amount NUMERIC(12, 2) NOT NULL,
                        alert_pct INTEGER NOT NULL DEFAULT 80,
                        is_active INTEGER DEFAULT 1,
                        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                        UNIQUE(category_id, month)
                    )
                    """
                )
            )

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
                pass

    # =========================================================================
    # FASE 3: Tabela provision_caixas (caixinhas de provisão)
    # =========================================================================
    if not _table_exists(inspector, "provision_caixas"):
        with engine.begin() as conn:
            conn.execute(
                text(
                    """
                    CREATE TABLE provision_caixas (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        name VARCHAR(160) NOT NULL,
                        target_amount NUMERIC(12, 2) NOT NULL,
                        reserved_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
                        due_date DATE NOT NULL,
                        account_id INTEGER REFERENCES accounts(id),
                        status VARCHAR(20) NOT NULL DEFAULT 'active',
                        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                    )
                    """
                )
            )

    # =========================================================================
    # FASE 3: Tabela categorization_rules (regras de importação)
    # =========================================================================
    if not _table_exists(inspector, "categorization_rules"):
        with engine.begin() as conn:
            conn.execute(
                text(
                    """
                    CREATE TABLE categorization_rules (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        keyword VARCHAR(160) NOT NULL,
                        category_id INTEGER NOT NULL REFERENCES categories(id),
                        is_active INTEGER DEFAULT 1,
                        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                        UNIQUE(keyword)
                    )
                    """
                )
            )

    # =========================================================================
    # FASE 3: Tabela import_jobs (controle de importações pendentes/offline)
    # =========================================================================
    if not _table_exists(inspector, "import_jobs"):
        with engine.begin() as conn:
            conn.execute(
                text(
                    """
                    CREATE TABLE import_jobs (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        source VARCHAR(20) NOT NULL,  -- ofx, csv, manual
                        file_name VARCHAR(260),
                        status VARCHAR(20) NOT NULL DEFAULT 'pending',  -- pending, synced, error
                        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                        synced_at DATETIME
                    )
                    """
                )
            )
