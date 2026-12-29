from sqlalchemy.orm import Session, joinedload
from sqlalchemy import func, extract, or_, and_, text, case
from datetime import date, datetime, timedelta
import calendar
from decimal import Decimal, ROUND_HALF_UP

from . import models, schemas


# =========================================================================
# Contas
# =========================================================================
def get_accounts(db: Session):
    return db.query(models.Account).filter(models.Account.is_active == True).all()


def create_account(db: Session, account: schemas.AccountCreate):
    db_obj = models.Account(**account.model_dump())
    db.add(db_obj)
    db.commit()
    db.refresh(db_obj)
    return db_obj


# =========================================================================
# Categorias
# =========================================================================
def get_categories(db: Session):
    return db.query(models.Category).filter(models.Category.is_active == True).all()


def create_category(db: Session, category: schemas.CategoryCreate):
    db_obj = models.Category(**category.model_dump())
    db.add(db_obj)
    db.commit()
    db.refresh(db_obj)
    return db_obj


# =========================================================================
# Cartões
# =========================================================================
def get_credit_cards(db: Session):
    return db.query(models.CreditCard).filter(models.CreditCard.is_active == True).all()


def create_credit_card(db: Session, card: schemas.CreditCardCreate):
    db_obj = models.CreditCard(**card.model_dump())
    db.add(db_obj)
    db.commit()
    db.refresh(db_obj)
    return db_obj


def update_credit_card(db: Session, card_id: int, data: schemas.CreditCardUpdate):
    db_obj = db.query(models.CreditCard).filter(models.CreditCard.id == card_id).first()
    if not db_obj:
        return None
    update_data = data.model_dump(exclude_unset=True)
    for field, value in update_data.items():
        setattr(db_obj, field, value)
    db.commit()
    db.refresh(db_obj)
    return db_obj


def delete_credit_card(db: Session, card_id: int) -> bool:
    db_obj = db.query(models.CreditCard).filter(models.CreditCard.id == card_id).first()
    if not db_obj:
        return False
    db.delete(db_obj)
    db.commit()
    return True


# =========================================================================
# Transações (Fase 1 + suporte a parcelamento Fase 2)
# =========================================================================
def get_transactions(
    db: Session,
    month: str = None,
    type: str = None,
    search: str = None,
    status: str = None,
    include_installments: bool = True,
):
    q = db.query(models.Transaction).options(
        joinedload(models.Transaction.category),
        joinedload(models.Transaction.account),
        joinedload(models.Transaction.credit_card),
    )
    if month:
        year, m = month.split("-")
        q = q.filter(
            extract("year", models.Transaction.date) == int(year),
            extract("month", models.Transaction.date) == int(m),
        )
    if type:
        q = q.filter(models.Transaction.type == type)
    if status:
        q = q.filter(models.Transaction.status == status)
    if search:
        q = q.filter(models.Transaction.description.ilike(f"%{search}%"))
    if not include_installments:
        q = q.filter(models.Transaction.installment_group_id.is_(None))
    return q.order_by(models.Transaction.date.desc(), models.Transaction.id.desc()).all()


def get_transaction(db: Session, tx_id: int):
    return db.query(models.Transaction).filter(models.Transaction.id == tx_id).first()


def create_transaction(db: Session, tx: schemas.TransactionCreate):
    data = tx.model_dump(exclude_unset=True)
    db_obj = models.Transaction(**data)
    db.add(db_obj)
    db.commit()
    db.refresh(db_obj)
    return db_obj


def create_transaction_with_installments(db: Session, tx: schemas.TransactionCreate):
    """
    Cria um lançamento parcelado:
    - Gera N transações (uma por parcela) com datas mensais a partir de first_due_date.
    - Vincula todas ao mesmo installment_group_id.
    - O valor da última parcela recebe o restante do arredondamento.
    """
    total = tx.total_installments or 1
    group = models.InstallmentGroup(
        description=tx.description,
        card_id=tx.credit_card_id,
        total_installments=total,
        first_due_date=tx.date,
        total_amount=tx.amount,
    )
    db.add(group)
    db.flush()  # pega o id do grupo

    base_amount = (tx.amount / total).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    remainder = tx.amount - (base_amount * (total - 1))

    created = []
    for i in range(1, total + 1):
        # Soma i-1 meses à data da primeira parcela
        due_date = add_months(tx.date, i - 1)
        amount = remainder if i == total else base_amount
        t = models.Transaction(
            type=tx.type,
            amount=amount,
            date=due_date,
            description=f"{tx.description} ({i}/{total})",
            category_id=tx.category_id,
            credit_card_id=tx.credit_card_id,
            account_id=tx.account_id,
            status=tx.status,
            notes=tx.notes,
            installment_group_id=group.id,
            installment_number=i,
            total_installments=total,
        )
        db.add(t)
        created.append(t)

    db.commit()
    for t in created:
        db.refresh(t)
    return created[0], group, created


def update_transaction(db: Session, db_obj: models.Transaction, tx: schemas.TransactionCreate, scope: str = "current"):
    """
    scope:
      - 'current': edita apenas esta parcela/transação
      - 'future': edita esta e todas as parcelas futuras do mesmo grupo
      - 'all': edita todas as parcelas do grupo
    """
    fields = tx.model_dump(exclude_unset=True)

    if db_obj.installment_group_id and scope in ("future", "all"):
        # Busca parcelas afetadas
        q = db.query(models.Transaction).filter(
            models.Transaction.installment_group_id == db_obj.installment_group_id
        )
        if scope == "future":
            q = q.filter(models.Transaction.installment_number >= db_obj.installment_number)
        # 'all' já pega tudo do grupo
        targets = q.order_by(models.Transaction.installment_number).all()
    else:
        targets = [db_obj]

    for t in targets:
        for field, value in fields.items():
            # Não sobrescreve campos de parcelamento automaticamente
            setattr(t, field, value)
        db.add(t)

    db.commit()
    db.refresh(db_obj)
    return db_obj


def delete_transaction(db: Session, db_obj: models.Transaction, scope: str = "current"):
    """
    scope:
      - 'current': exclui apenas esta parcela
      - 'future': exclui esta e todas as parcelas futuras do mesmo grupo
      - 'all': exclui todas as parcelas do grupo
    """
    if db_obj.installment_group_id and scope in ("future", "all"):
        q = db.query(models.Transaction).filter(
            models.Transaction.installment_group_id == db_obj.installment_group_id
        )
        if scope == "future":
            q = q.filter(models.Transaction.installment_number >= db_obj.installment_number)
        targets = q.all()
    else:
        targets = [db_obj]

    for t in targets:
        db.delete(t)
    db.commit()


def toggle_paid_status(db: Session, tx_id: int):
    tx = get_transaction(db, tx_id)
    if not tx:
        return None
    tx.status = "paid" if tx.status == "pending" else "pending"
    db.commit()
    db.refresh(tx)
    return tx


# =========================================================================
# Grupos de parcelamento
# =========================================================================
def get_installment_groups(db: Session, card_id: int = None):
    q = db.query(models.InstallmentGroup).filter(models.InstallmentGroup.is_active == True)
    if card_id:
        q = q.filter(models.InstallmentGroup.card_id == card_id)
    return q.order_by(models.InstallmentGroup.first_due_date.desc()).all()


def get_installment_group(db: Session, group_id: int):
    return (
        db.query(models.InstallmentGroup)
        .options(joinedload(models.InstallmentGroup.transactions))
        .filter(models.InstallmentGroup.id == group_id)
        .first()
    )


# =========================================================================
# Faturas de cartão (Fase 2)
# =========================================================================
def get_card_bills(db: Session):
    """
    Retorna a fatura fechada (útil ciclo passado) e a fatura atual/aberta (ciclo corrente)
    para cada cartão, considerando closing_day e due_day.
    """
    cards = get_credit_cards(db)
    today = date.today()
    bills = []

    for card in cards:
        closing = card.closing_day or 10
        due = card.due_day or 20

        # Período da fatura ABERTA: do último fechamento até o próximo fechamento
        # Calcula o fechamento mais recente <= hoje
        def closing_on_or_before(d: date) -> date:
            # tenta o fechamento deste mês
            c = date(d.year, d.month, min(closing, calendar.monthrange(d.year, d.month)[1]))
            if c <= d:
                return c
            # senão, fechamento do mês anterior
            prev = d.replace(day=1) - timedelta(days=1)
            return date(prev.year, prev.month, min(closing, calendar.monthrange(prev.year, prev.month)[1]))

        def next_closing(after: date) -> date:
            # primeiro fechamento estritamente depois de 'after'
            c = date(after.year, after.month, min(closing, calendar.monthrange(after.year, after.month)[1]))
            if c > after:
                return c
            nxt = (after.replace(day=28) + timedelta(days=4)).replace(day=1)
            return date(nxt.year, nxt.month, min(closing, calendar.monthrange(nxt.year, nxt.month)[1]))

        last_close = closing_on_or_before(today)
        next_close = next_closing(last_close)

        period_start = last_close + timedelta(days=1)
        period_end = next_close

        # Transações do cartão no período da fatura aberta
        txs = (
            db.query(models.Transaction)
            .filter(
                models.Transaction.credit_card_id == card.id,
                models.Transaction.date >= period_start,
                models.Transaction.date <= period_end,
            )
            .all()
        )

        total = sum((t.amount for t in txs), Decimal("0.00"))
        paid = sum((t.amount for t in txs if t.status == "paid"), Decimal("0.00"))
        pending = sum((t.amount for t in txs if t.status == "pending"), Decimal("0.00"))

        status = "closed" if today > next_close else "open"

        bills.append(
            schemas.CardBill(
                card_id=card.id,
                card_name=card.name,
                last_four=card.last_four,
                closing_day=closing,
                due_day=due,
                status=status,
                period_start=period_start.isoformat(),
                period_end=period_end.isoformat(),
                total=total,
                paid=paid,
                pending=pending,
            )
        )

    return bills


# =========================================================================
# Comprometimento futuro (Fase 2)
# =========================================================================
def get_future_commitment(db: Session, months: int = 6):
    """
    Soma, para cada um dos próximos N meses, o estimado da fatura do cartão
    (parcelas futuras + lançamentos pendentes) mais despesas fixas pendentes.
    """
    today = date.today()
    cards = get_credit_cards(db)
    result = []

    for i in range(months):
        target = today.replace(day=1) + timedelta(days=32 * i)
        target = target.replace(day=1)
        month_key = target.strftime("%Y-%m")

        first = target
        last = target.replace(day=calendar.monthrange(target.year, target.month)[1])

        # Faturas estimadas dos cartões neste mês (transações com vencimento entre first e last)
        card_total = Decimal("0.00")
        for card in cards:
            closing = card.closing_day or 10
            # Qual fechamento cai neste mês?
            c = date(target.year, target.month, min(closing, calendar.monthrange(target.year, target.month)[1]))
            if first <= c <= last:
                # Somar transações do cartão cuja data está entre o fechamento anterior e este fechamento
                prev_close = (c.replace(day=1) - timedelta(days=1))
                prev_close = date(prev_close.year, prev_close.month, min(closing, calendar.monthrange(prev_close.year, prev_close.month)[1]))
                txs = (
                    db.query(func.coalesce(func.sum(models.Transaction.amount), 0))
                    .filter(
                        models.Transaction.credit_card_id == card.id,
                        models.Transaction.date > prev_close,
                        models.Transaction.date <= c,
                    )
                    .scalar()
                ) or Decimal("0.00")
                card_total += txs

        # Despesas fixas/pendentes no mês (não parceladas, para não duplicar)
        fixed = (
            db.query(func.coalesce(func.sum(models.Transaction.amount), 0))
            .filter(
                models.Transaction.type == "expense",
                models.Transaction.status == "pending",
                models.Transaction.installment_group_id.is_(None),
                models.Transaction.date >= first,
                models.Transaction.date <= last,
            )
            .scalar()
        ) or Decimal("0.00")

        result.append(
            schemas.FutureCommitment(
                month=month_key,
                estimated_bill=card_total,
                fixed_expenses=fixed,
                total=card_total + fixed,
            )
        )

    return result


# =========================================================================
# Projeção de fluxo de caixa (Fase 2)
# =========================================================================
def get_cash_flow_projection(db: Session, days: int = 30):
    """
    Projeta saldo de caixa para os próximos N dias:
    saldo_atual_contas + receitas_previstas - despesas_previstas (inclui faturas cartão).
    """
    today = date.today()
    accounts = get_accounts(db)
    current_balance = sum((a.balance or Decimal("0.00") for a in accounts), Decimal("0.00"))

    end_date = today + timedelta(days=days)

    # Receitas previstas (income, qualquer status, data no intervalo)
    income_q = (
        db.query(func.coalesce(func.sum(models.Transaction.amount), 0))
        .filter(
            models.Transaction.type == "income",
            models.Transaction.date >= today,
            models.Transaction.date <= end_date,
        )
        .scalar()
    ) or Decimal("0.00")

    # Despesas previstas (expense, qualquer status, data no intervalo)
    expense_q = (
        db.query(func.coalesce(func.sum(models.Transaction.amount), 0))
        .filter(
            models.Transaction.type == "expense",
            models.Transaction.date >= today,
            models.Transaction.date <= end_date,
        )
        .scalar()
    ) or Decimal("0.00")

    # Monta série diária simplificada (agrupada por data)
    daily = []
    running = current_balance
    critical_days = []
    # Limiar crítico: saldo projetado <= 0
    threshold = Decimal("0.00")

    # Busca transações dia a dia no intervalo
    txs_by_date = {}
    all_txs = (
        db.query(models.Transaction)
        .filter(
            models.Transaction.date >= today,
            models.Transaction.date <= end_date,
        )
        .all()
    )
    for t in all_txs:
        d = t.date.isoformat()
        txs_by_date.setdefault(d, []).append(t)

    delta = timedelta(days=1)
    d = today
    while d <= end_date:
        d_iso = d.isoformat()
        inc = sum((t.amount for t in txs_by_date.get(d_iso, []) if t.type == "income"), Decimal("0.00"))
        exp = sum((t.amount for t in txs_by_date.get(d_iso, []) if t.type == "expense"), Decimal("0.00"))
        running = running + inc - exp
        critical = running <= threshold
        if critical:
            critical_days.append(d_iso)
        daily.append(
            schemas.CashFlowDay(
                date=d_iso,
                projected_income=inc,
                projected_expense=exp,
                projected_balance=running,
                critical=critical,
            )
        )
        d += delta

    return schemas.CashFlowProjection(
        days=days,
        current_balance=current_balance,
        projected_balance=running,
        total_income=income_q,
        total_expense=expense_q,
        critical_days=critical_days,
        daily=daily,
    )


# =========================================================================
# Orçamento por categoria / envelopes (Fase 2)
# =========================================================================
def get_budgets(db: Session, month: str = None):
    q = db.query(models.Budget).options(joinedload(models.Budget.category)).filter(
        models.Budget.is_active == True
    )
    if month:
        q = q.filter(models.Budget.month == month)
    return q.order_by(models.Budget.month, models.Budget.id).all()


def create_budget(db: Session, budget: schemas.BudgetCreate):
    db_obj = models.Budget(**budget.model_dump())
    db.add(db_obj)
    db.commit()
    db.refresh(db_obj)
    return db_obj


def update_budget(db: Session, budget_id: int, data: schemas.BudgetCreate):
    db_obj = db.query(models.Budget).filter(models.Budget.id == budget_id).first()
    if not db_obj:
        return None
    for field, value in data.model_dump().items():
        setattr(db_obj, field, value)
    db.commit()
    db.refresh(db_obj)
    return db_obj


def delete_budget(db: Session, budget_id: int) -> bool:
    db_obj = db.query(models.Budget).filter(models.Budget.id == budget_id).first()
    if not db_obj:
        return False
    db.delete(db_obj)
    db.commit()
    return True


def get_budget_spending(db: Session, month: str = None):
    """
    Retorna orçamentos com gasto realizado, percentual, alerta e sobra diária.
    """
    today = date.today()
    month = month or today.strftime("%Y-%m")
    year, m = month.split("-")
    first = date(int(year), int(m), 1)
    last = date(int(year), int(m), calendar.monthrange(int(year), int(m))[1])

    budgets = get_budgets(db, month=month)
    result = []

    # Gastos por categoria no mês (apenas despesas, inclui parcelas)
    spending = {}
    rows = (
        db.query(
            models.Transaction.category_id,
            func.coalesce(func.sum(models.Transaction.amount), 0).label("total"),
        )
        .filter(
            models.Transaction.type == "expense",
            models.Transaction.is_reimbursable != 1,
            models.Transaction.date >= first,
            models.Transaction.date <= last,
        )
        .group_by(models.Transaction.category_id)
        .all()
    )
    for cat_id, total in rows:
        spending[cat_id] = total or Decimal("0.00")

    days_in_month = (last - first).days + 1
    days_passed = max((today - first).days + 1, 1) if today >= first else 1
    days_left = max(days_in_month - days_passed, 0)

    for b in budgets:
        spent = spending.get(b.category_id, Decimal("0.00"))
        limit = b.limit_amount
        remaining = limit - spent
        pct = float((spent / limit) * 100) if limit else 0.0
        alert = pct >= (b.alert_pct or 80)
        daily_surplus = (remaining / days_left) if days_left > 0 else Decimal("0.00")

        result.append(
            schemas.BudgetWithSpending(
                id=b.id,
                category_id=b.category_id,
                month=b.month,
                limit_amount=limit,
                alert_pct=b.alert_pct,
                is_active=b.is_active,
                created_at=b.created_at,
                category=b.category,
                spent=spent,
                remaining=remaining,
                pct_used=pct,
                alert_triggered=alert,
                daily_surplus=daily_surplus,
            )
        )

    return result


# =========================================================================
# Dashboard (Fase 1 atualizado + Fase 2)
# =========================================================================
def get_dashboard_summary(db: Session):
    today = date.today()
    first_day = today.replace(day=1)
    last_day = today.replace(day=calendar.monthrange(today.year, today.month)[1])

    current_balance = (
        db.query(func.coalesce(func.sum(models.Account.balance), 0))
        .filter(models.Account.is_active == True)
        .scalar()
    ) or Decimal("0.00")

    pending_expenses = (
        db.query(func.coalesce(func.sum(models.Transaction.amount), 0))
        .filter(
            models.Transaction.type == "expense",
            models.Transaction.status == "pending",
            models.Transaction.date >= first_day,
            models.Transaction.date <= last_day,
        )
        .scalar()
    ) or Decimal("0.00")

    free_balance = current_balance - pending_expenses

    monthly_income = (
        db.query(func.coalesce(func.sum(models.Transaction.amount), 0))
        .filter(
            models.Transaction.type == "income",
            models.Transaction.date >= first_day,
            models.Transaction.date <= last_day,
        )
        .scalar()
    ) or Decimal("0.00")

    monthly_expense = (
        db.query(func.coalesce(func.sum(models.Transaction.amount), 0))
        .filter(
            models.Transaction.type == "expense",
            models.Transaction.is_reimbursable != 1,
            models.Transaction.date >= first_day,
            models.Transaction.date <= last_day,
        )
        .scalar()
    ) or Decimal("0.00")

    card_current_bill = (
        db.query(func.coalesce(func.sum(models.CreditCard.current_balance), 0))
        .filter(models.CreditCard.is_active == True)
        .scalar()
    ) or Decimal("0.00")

    # Fase 2: próxima fatura estimada + comprometimento futuro
    bills = get_card_bills(db)
    next_bill = sum((b.pending for b in bills if b.status == "open"), Decimal("0.00"))

    commitments = get_future_commitment(db, months=6)
    future_total = sum((c.total for c in commitments), Decimal("0.00"))

    return schemas.DashboardSummary(
        current_balance=current_balance,
        free_balance=free_balance,
        monthly_income=monthly_income,
        monthly_expense=monthly_expense,
        card_current_bill=card_current_bill,
        next_bill_estimate=next_bill,
        future_commitment_total=future_total,
    )


def get_expenses_by_category(db: Session, month: str = None):
    today = date.today()
    first_day = today.replace(day=1)
    last_day = today.replace(day=calendar.monthrange(today.year, today.month)[1])

    q = (
        db.query(
            models.Category.name,
            models.Category.color,
            func.sum(models.Transaction.amount).label("total"),
        )
        .join(models.Transaction, models.Transaction.category_id == models.Category.id)
        .filter(models.Transaction.type == "expense")
        .filter(models.Transaction.is_reimbursable != 1)
    )
    if month:
        year, m = month.split("-")
        q = q.filter(
            extract("year", models.Transaction.date) == int(year),
            extract("month", models.Transaction.date) == int(m),
        )
    else:
        q = q.filter(models.Transaction.date >= first_day, models.Transaction.date <= last_day)

    q = q.group_by(models.Category.id, models.Category.name, models.Category.color)
    rows = q.all()
    return [
        {"category": r[0], "color": r[1] or "#94A3B8", "total": float(r[2] or 0)}
        for r in rows
    ]


def get_recent_transactions(db: Session, limit: int = 5):
    return (
        db.query(models.Transaction)
        .options(joinedload(models.Transaction.category))
        .order_by(models.Transaction.date.desc(), models.Transaction.id.desc())
        .limit(limit)
        .all()
    )


# =========================================================================
# Utilitário
# =========================================================================
def add_months(d: date, n: int) -> date:
    """Soma n meses a uma data, ajustando para o último dia válido do mês destino."""
    month = d.month - 1 + n
    year = d.year + month // 12
    month = month % 12 + 1
    day = min(d.day, calendar.monthrange(year, month)[1])
    return date(year, month, day)


# =========================================================================
# FASE 3: Caixinhas de Provisão (Despesas Sazonais / Anuais)
# =========================================================================
def get_provision_caixas(db: Session, status: str = None):
    q = db.query(models.ProvisionCaixa).options(
        joinedload(models.ProvisionCaixa.account)
    )
    if status:
        q = q.filter(models.ProvisionCaixa.status == status)
    return q.order_by(models.ProvisionCaixa.due_date.asc()).all()


def create_provision_caixa(db: Session, data: schemas.ProvisionCaixaCreate):
    db_obj = models.ProvisionCaixa(**data.model_dump())
    db.add(db_obj)
    db.commit()
    db.refresh(db_obj)
    return _provision_with_suggestion(db, db_obj)


def update_provision_caixa(db: Session, caixa_id: int, data: schemas.ProvisionCaixaCreate):
    db_obj = db.query(models.ProvisionCaixa).filter(models.ProvisionCaixa.id == caixa_id).first()
    if not db_obj:
        return None
    for field, value in data.model_dump().items():
        setattr(db_obj, field, value)
    db.commit()
    db.refresh(db_obj)
    return _provision_with_suggestion(db, db_obj)


def delete_provision_caixa(db: Session, caixa_id: int) -> bool:
    db_obj = db.query(models.ProvisionCaixa).filter(models.ProvisionCaixa.id == caixa_id).first()
    if not db_obj:
        return False
    db.delete(db_obj)
    db.commit()
    return True


def aportar_provision_caixa(db: Session, caixa_id: int, amount: Decimal):
    """Adiciona um valor reservado à caixinha e cria um lançamento de saída na conta vinculada."""
    db_obj = db.query(models.ProvisionCaixa).filter(models.ProvisionCaixa.id == caixa_id).first()
    if not db_obj:
        return None
    db_obj.reserved_amount = (db_obj.reserved_amount or Decimal("0.00")) + amount
    if db_obj.reserved_amount >= db_obj.target_amount:
        db_obj.status = "liquidated"
    db.commit()
    db.refresh(db_obj)
    return _provision_with_suggestion(db, db_obj)


def liquidar_provision_caixa(db: Session, caixa_id: int):
    """Marca a caixinha como liquidada (paga)."""
    db_obj = db.query(models.ProvisionCaixa).filter(models.ProvisionCaixa.id == caixa_id).first()
    if not db_obj:
        return None
    db_obj.status = "liquidated"
    db.commit()
    db.refresh(db_obj)
    return _provision_with_suggestion(db, db_obj)


def _provision_with_suggestion(db: Session, caixa: models.ProvisionCaixa):
    """Calcula o aporte mensal sugerido com base nos meses restantes até o vencimento."""
    today = date.today()
    remaining = (caixa.target_amount or Decimal("0.00")) - (caixa.reserved_amount or Decimal("0.00"))
    if remaining <= 0:
        monthly = Decimal("0.00")
    else:
        # Meses cheios entre hoje e a data de vencimento
        months_left = (caixa.due_date.year - today.year) * 12 + (caixa.due_date.month - today.month)
        if caixa.due_date.day < today.day:
            months_left -= 1
        months_left = max(months_left, 1)
        monthly = (remaining / months_left).quantize(Decimal("0.01"))
    return schemas.ProvisionCaixaResponse(
        id=caixa.id,
        name=caixa.name,
        target_amount=caixa.target_amount,
        reserved_amount=caixa.reserved_amount,
        due_date=caixa.due_date,
        account_id=caixa.account_id,
        status=caixa.status,
        is_active=caixa.status == "active",
        created_at=caixa.created_at,
        monthly_suggested=monthly,
    )


# =========================================================================
# FASE 3: Regras de categorização (importação)
# =========================================================================
def get_categorization_rules(db: Session, active_only: bool = True):
    q = db.query(models.CategorizationRule).options(joinedload(models.CategorizationRule.category))
    if active_only:
        q = q.filter(models.CategorizationRule.is_active == True)
    return q.order_by(models.CategorizationRule.keyword.asc()).all()


def create_categorization_rule(db: Session, data: schemas.CategorizationRuleCreate):
    db_obj = models.CategorizationRule(**data.model_dump())
    db.add(db_obj)
    db.commit()
    db.refresh(db_obj)
    return db_obj


def update_categorization_rule(db: Session, rule_id: int, data: schemas.CategorizationRuleCreate):
    db_obj = db.query(models.CategorizationRule).filter(models.CategorizationRule.id == rule_id).first()
    if not db_obj:
        return None
    for field, value in data.model_dump().items():
        setattr(db_obj, field, value)
    db.commit()
    db.refresh(db_obj)
    return db_obj


def delete_categorization_rule(db: Session, rule_id: int) -> bool:
    db_obj = db.query(models.CategorizationRule).filter(models.CategorizationRule.id == rule_id).first()
    if not db_obj:
        return False
    db.delete(db_obj)
    db.commit()
    return True


def apply_categorization_rules(db: Session, description: str):
    """Retorna a categoria sugerida por regra para uma descrição, ou None."""
    desc_upper = (description or "").upper()
    rules = get_categorization_rules(db, active_only=True)
    for r in rules:
        if r.keyword.upper() in desc_upper:
            return r.category_id
    return None


# =========================================================================
# FASE 3: Importação de extrato (OFX / CSV) + Duplicidade
# =========================================================================
def create_import_job(db: Session, source: str, file_name: str = None):
    db_obj = models.ImportJob(source=source, file_name=file_name, status="pending")
    db.add(db_obj)
    db.commit()
    db.refresh(db_obj)
    return db_obj


def mark_import_job_synced(db: Session, job_id: int):
    db_obj = db.query(models.ImportJob).filter(models.ImportJob.id == job_id).first()
    if not db_obj:
        return None
    db_obj.status = "synced"
    from datetime import datetime as _dt
    db_obj.synced_at = _dt.utcnow()
    db.commit()
    db.refresh(db_obj)
    return db_obj


def detect_duplicates(db: Session, items: list):
    """
    Compara cada item importado com lançamentos existentes.
    Duplicidade: mesma data (±1 dia), mesmo valor exato e descrição semelhante.
    Retorna lista de (idx, reason) para itens duplicados.
    """
    duplicates = {}
    if not items:
        return duplicates

    existing = db.query(models.Transaction).all()
    for idx, it in enumerate(items):
        it_date = it.get("date")
        it_amount = it.get("amount")
        it_desc = (it.get("description") or "").strip().lower()

        for ex in existing:
            # Tolerância de ±1 dia na data
            date_diff = abs((it_date - ex.date).days) if it_date and ex.date else 999
            if date_diff > 1:
                continue
            # Valor exato
            if it_amount is not None and abs(float(it_amount) - float(ex.amount)) > 0.005:
                continue
            # Descrição semelhante (contém ou é contida)
            ex_desc = (ex.description or "").strip().lower()
            if it_desc and ex_desc and (it_desc in ex_desc or ex_desc in it_desc):
                duplicates[idx] = f"Possível duplicata de #{ex.id} ({format_date_br(ex.date)})"
                break
    return duplicates


def format_date_br(d: date) -> str:
    return d.strftime("%d/%m/%Y")


from sqlalchemy import case


def case_when_received(amount_col, status_col):
    return case((status_col == "received", amount_col), else_=Decimal("0.00"))


# =========================================================================
# FASE 3: Conciliação de reembolso
# =========================================================================
def get_reimbursement_summary(db: Session):
    """Total a receber por pessoa/entidade."""
    rows = (
        db.query(
            models.Transaction.reimbursement_person,
            func.coalesce(func.sum(models.Transaction.amount), 0).label("total"),
            func.coalesce(func.sum(
                case_when_received(models.Transaction.amount, models.Transaction.reimbursement_status)
            ), 0).label("received"),
        )
        .filter(
            models.Transaction.is_reimbursable == 1,
            models.Transaction.reimbursement_person.isnot(None),
        )
        .group_by(models.Transaction.reimbursement_person)
        .all()
    )
    by_person = []
    total_pending = Decimal("0.00")
    total_received = Decimal("0.00")
    for person, total, received in rows:
        total = total or Decimal("0.00")
        received = received or Decimal("0.00")
        pending = total - received
        total_pending += pending
        total_received += received
        by_person.append({
            "person": person,
            "total": total,
            "received": received,
            "pending": pending,
        })
    return schemas.ReimbursementSummary(
        total_pending=total_pending,
        total_received=total_received,
        by_person=by_person,
    )


def mark_reimbursement_received(db: Session, transaction_id: int, received_at: date = None):
    tx = db.query(models.Transaction).filter(models.Transaction.id == transaction_id).first()
    if not tx:
        return None
    tx.reimbursement_status = "received"
    from datetime import datetime as _dt
    tx.reimbursed_at = received_at or _dt.utcnow().date()
    db.commit()
    db.refresh(tx)
    return tx


def get_reimbursable_transactions(db: Session, include_in_totals: bool = False):
    """Retorna lançamentos reembolsáveis. Se include_in_totals=False, exclui dos totais principais."""
    q = db.query(models.Transaction).options(
        joinedload(models.Transaction.category)
    ).filter(models.Transaction.is_reimbursable == 1)
    return q.order_by(models.Transaction.date.desc(), models.Transaction.id.desc()).all()


# =========================================================================
# Utilitário
# =========================================================================
def add_months(d: date, n: int) -> date:
    """Soma n meses a uma data, ajustando para o último dia válido do mês destino."""
    month = d.month - 1 + n
    year = d.year + month // 12
    month = month % 12 + 1
    day = min(d.day, calendar.monthrange(year, month)[1])
    return date(year, month, day)

