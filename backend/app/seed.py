from datetime import date
from decimal import Decimal

from . import models


def seed_if_empty(db):
    if db.query(models.Account).first():
        return

    today = date.today()

    categories = [
        models.Category(name="Salário", type="income", icon="arrow-down", color="#10B981"),
        models.Category(name="Alimentação", type="expense", icon="utensils", color="#F43F5E"),
        models.Category(name="Transporte", type="expense", icon="car", color="#3B82F6"),
        models.Category(name="Moradia", type="expense", icon="home", color="#8B5CF6"),
        models.Category(name="Lazer", type="expense", icon="gamepad-2", color="#A855F7"),
        models.Category(name="Saúde", type="expense", icon="heart", color="#EC4899"),
    ]
    db.add_all(categories)
    db.flush()

    salario = db.query(models.Category).filter_by(name="Salário").first()
    alimentacao = db.query(models.Category).filter_by(name="Alimentação").first()
    transporte = db.query(models.Category).filter_by(name="Transporte").first()
    saude = db.query(models.Category).filter_by(name="Saúde").first()
    lazer = db.query(models.Category).filter_by(name="Lazer").first()

    conta = models.Account(
        name="Conta Corrente", type="checking", balance=Decimal("5240.00"),
        color="#6366F1", icon="banknote",
    )
    db.add(conta)
    db.flush()

    cartao = models.CreditCard(
        name="Cartão Principal", last_four="1234", limit=Decimal("5000.00"),
        closing_day=10, due_day=20, current_balance=Decimal("1355.90"), color="#6366F1",
    )
    db.add(cartao)
    db.flush()

    txs = [
        models.Transaction(type="income", amount=Decimal("5000.00"), date=today.replace(day=5), description="Salário mensal", category_id=salario.id, account_id=conta.id, status="paid"),
        models.Transaction(type="expense", amount=Decimal("450.00"), date=today.replace(day=7), description="Supermercado", category_id=alimentacao.id, account_id=conta.id, status="paid"),
        models.Transaction(type="expense", amount=Decimal("80.00"), date=today.replace(day=9), description="Uber / 99", category_id=transporte.id, account_id=conta.id, status="pending"),
        models.Transaction(type="expense", amount=Decimal("120.00"), date=today.replace(day=12), description="Farmácia", category_id=saude.id, account_id=conta.id, status="paid"),
        models.Transaction(type="expense", amount=Decimal("35.90"), date=today.replace(day=14), description="Streaming", category_id=lazer.id, credit_card_id=cartao.id, status="pending"),
        models.Transaction(type="expense", amount=Decimal("210.00"), date=today.replace(day=18), description="Jantar", category_id=alimentacao.id, credit_card_id=cartao.id, status="pending"),
    ]
    db.add_all(txs)

    # Orçamentos de exemplo (Fase 2) — apenas se o banco estiver vazio
    current_month = today.strftime("%Y-%m")
    budgets = [
        models.Budget(category_id=alimentacao.id, month=current_month, limit_amount=Decimal("800.00"), alert_pct=80),
        models.Budget(category_id=transporte.id, month=current_month, limit_amount=Decimal("300.00"), alert_pct=80),
        models.Budget(category_id=saude.id, month=current_month, limit_amount=Decimal("200.00"), alert_pct=80),
        models.Budget(category_id=lazer.id, month=current_month, limit_amount=Decimal("400.00"), alert_pct=80),
    ]
    db.add_all(budgets)

    # =========================================================================
    # FASE 3: Dados de exemplo — Caixinhas de Provisão
    # =========================================================================
    provissoes = [
        models.ProvisionCaixa(
            name="IPVA 2027",
            target_amount=Decimal("1200.00"),
            reserved_amount=Decimal("300.00"),
            due_date=date(today.year + 1, 4, 15),
            account_id=conta.id,
            status="active",
        ),
        models.ProvisionCaixa(
            name="Seguro do Carro",
            target_amount=Decimal("850.00"),
            reserved_amount=Decimal("850.00"),
            due_date=date(today.year, 8, 20),
            account_id=conta.id,
            status="liquidated",
        ),
        models.ProvisionCaixa(
            name="Férias de Verão",
            target_amount=Decimal("3000.00"),
            reserved_amount=Decimal("600.00"),
            due_date=date(today.year, 12, 10),
            account_id=conta.id,
            status="active",
        ),
    ]
    db.add_all(provissoes)

    # =========================================================================
    # FASE 3: Regras de categorização automática (importação)
    # =========================================================================
    regras = [
        models.CategorizationRule(keyword="POSTO", category_id=transporte.id, is_active=True),
        models.CategorizationRule(keyword="UBER", category_id=transporte.id, is_active=True),
        models.CategorizationRule(keyword="99 ", category_id=transporte.id, is_active=True),
        models.CategorizationRule(keyword="SUPERMERCADO", category_id=alimentacao.id, is_active=True),
        models.CategorizationRule(keyword="FARMACIA", category_id=saude.id, is_active=True),
        models.CategorizationRule(keyword="SALARIO", category_id=salario.id, is_active=True),
    ]
    db.add_all(regras)

    # =========================================================================
    # FASE 3: Lançamento reembolsável de exemplo
    # =========================================================================
    tx_reemb = models.Transaction(
        type="expense",
        amount=Decimal("150.00"),
        date=today.replace(day=25),
        description="Consulta médica particular",
        category_id=saude.id,
        account_id=conta.id,
        status="paid",
        is_reimbursable=1,
        reimbursement_person="Empresa",
        reimbursement_status="pending",
    )
    db.add(tx_reemb)

    db.commit()
