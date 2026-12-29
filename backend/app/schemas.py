from decimal import Decimal
from datetime import date, datetime
from typing import Optional, List
from pydantic import BaseModel, ConfigDict


class AccountBase(BaseModel):
    name: str
    type: str = "checking"
    balance: Decimal = Decimal("0.00")
    color: str = "#6366F1"
    icon: str = "banknote"


class AccountCreate(AccountBase):
    pass


class AccountResponse(AccountBase):
    id: int
    model_config = ConfigDict(from_attributes=True)


class CategoryBase(BaseModel):
    name: str
    type: str  # income | expense
    icon: str = "tag"
    color: str = "#94A3B8"


class CategoryCreate(CategoryBase):
    pass


class CategoryResponse(CategoryBase):
    id: int
    model_config = ConfigDict(from_attributes=True)


class CreditCardBase(BaseModel):
    name: str
    last_four: str
    limit: Decimal
    closing_day: int = 10
    due_day: int = 20
    current_balance: Decimal = Decimal("0.00")
    color: str = "#6366F1"


class CreditCardCreate(CreditCardBase):
    pass


class CreditCardResponse(CreditCardBase):
    id: int
    model_config = ConfigDict(from_attributes=True)


class CreditCardUpdate(BaseModel):
    name: Optional[str] = None
    last_four: Optional[str] = None
    limit: Optional[Decimal] = None
    closing_day: Optional[int] = None
    due_day: Optional[int] = None
    color: Optional[str] = None


# ------------------------------------------------------------------
# Transações (com suporte a parcelamento Fase 2)
# ------------------------------------------------------------------
class TransactionBase(BaseModel):
    type: str  # income | expense
    amount: Decimal
    date: date
    description: str
    category_id: Optional[int] = None
    account_id: Optional[int] = None
    credit_card_id: Optional[int] = None
    status: str = "paid"  # paid | pending
    notes: Optional[str] = None

    # Parcelamento (opcional)
    installment_group_id: Optional[int] = None
    installment_number: Optional[int] = None
    total_installments: Optional[int] = None


class TransactionCreate(TransactionBase):
    pass


class TransactionResponse(TransactionBase):
    id: int
    created_at: datetime
    model_config = ConfigDict(from_attributes=True)


# ------------------------------------------------------------------
# Grupos de parcelamento (Fase 2)
# ------------------------------------------------------------------
class InstallmentGroupBase(BaseModel):
    description: str
    card_id: int
    total_installments: int
    first_due_date: date
    total_amount: Decimal


class InstallmentGroupCreate(InstallmentGroupBase):
    pass


class InstallmentGroupResponse(InstallmentGroupBase):
    id: int
    is_active: bool
    created_at: datetime
    model_config = ConfigDict(from_attributes=True)


class InstallmentGroupWithTransactions(InstallmentGroupResponse):
    transactions: List[TransactionResponse] = []


# ------------------------------------------------------------------
# Orçamento por categoria / envelopes (Fase 2)
# ------------------------------------------------------------------
class BudgetBase(BaseModel):
    category_id: int
    month: str  # YYYY-MM
    limit_amount: Decimal
    alert_pct: int = 80


class BudgetCreate(BudgetBase):
    pass


class BudgetResponse(BudgetBase):
    id: int
    is_active: bool
    created_at: datetime
    model_config = ConfigDict(from_attributes=True)


class BudgetWithSpending(BudgetResponse):
    spent: Decimal = Decimal("0.00")
    remaining: Decimal = Decimal("0.00")
    pct_used: float = 0.0
    alert_triggered: bool = False
    daily_surplus: Decimal = Decimal("0.00")


# ------------------------------------------------------------------
# Fatura do cartão (Fase 2)
# ------------------------------------------------------------------
class CardBill(BaseModel):
    card_id: int
    card_name: str
    last_four: str
    closing_day: int
    due_day: int
    status: str  # closed | open
    period_start: str
    period_end: str
    total: Decimal
    paid: Decimal = Decimal("0.00")
    pending: Decimal = Decimal("0.00")
    model_config = ConfigDict(from_attributes=True)


# ------------------------------------------------------------------
# Comprometimento futuro (Fase 2)
# ------------------------------------------------------------------
class FutureCommitment(BaseModel):
    month: str  # YYYY-MM
    estimated_bill: Decimal
    fixed_expenses: Decimal
    total: Decimal


# ------------------------------------------------------------------
# Projeção de fluxo de caixa (Fase 2)
# ------------------------------------------------------------------
class CashFlowDay(BaseModel):
    date: str
    projected_income: Decimal = Decimal("0.00")
    projected_expense: Decimal = Decimal("0.00")
    projected_balance: Decimal = Decimal("0.00")
    critical: bool = False


class CashFlowProjection(BaseModel):
    days: int
    current_balance: Decimal
    projected_balance: Decimal
    total_income: Decimal
    total_expense: Decimal
    critical_days: List[str]
    daily: List[CashFlowDay]


# ------------------------------------------------------------------
# Dashboard estendido (Fase 2)
# ------------------------------------------------------------------
class DashboardSummary(BaseModel):
    current_balance: Decimal
    free_balance: Decimal
    monthly_income: Decimal
    monthly_expense: Decimal
    card_current_bill: Decimal

    # Fase 2
    next_bill_estimate: Decimal = Decimal("0.00")
    future_commitment_total: Decimal = Decimal("0.00")


# =========================================================================
# FASE 3: Caixinhas de Provisão (Despesas Sazonais / Anuais)
# =========================================================================
class ProvisionCaixaBase(BaseModel):
    name: str
    target_amount: Decimal
    reserved_amount: Decimal = Decimal("0.00")
    due_date: date
    account_id: Optional[int] = None
    status: str = "active"


class ProvisionCaixaCreate(ProvisionCaixaBase):
    pass


class ProvisionCaixaResponse(ProvisionCaixaBase):
    id: int
    monthly_suggested: Decimal = Decimal("0.00")
    is_active: bool
    created_at: datetime
    model_config = ConfigDict(from_attributes=True)


class ProvisionCaixaAportar(BaseModel):
    amount: Decimal


# =========================================================================
# FASE 3: Regras de categorização (importação)
# =========================================================================
class CategorizationRuleBase(BaseModel):
    keyword: str
    category_id: int
    is_active: bool = True


class CategorizationRuleCreate(CategorizationRuleBase):
    pass


class CategorizationRuleResponse(CategorizationRuleBase):
    id: int
    created_at: datetime
    model_config = ConfigDict(from_attributes=True)


# =========================================================================
# FASE 3: Importação de extrato (OFX / CSV)
# =========================================================================
class ImportItemPreview(BaseModel):
    id: Optional[int] = None  # id temporário local da pré-visualização
    date: date
    description: str
    amount: Decimal
    type: str  # income | expense
    category_id: Optional[int] = None
    category_name: Optional[str] = None
    suggested_category_id: Optional[int] = None
    is_duplicate: bool = False
    duplicate_reason: Optional[str] = None
    selected: bool = True


class ImportPreviewResponse(BaseModel):
    job_id: int
    source: str
    file_name: Optional[str]
    total_items: int
    duplicates: int
    items: List[ImportItemPreview]


class ImportCommitRequest(BaseModel):
    job_id: int
    item_ids: List[int]  # ids dos itens selecionados para gravar


# =========================================================================
# FASE 3: Conciliação de reembolso
# =========================================================================
class ReimbursementSummary(BaseModel):
    total_pending: Decimal = Decimal("0.00")
    total_received: Decimal = Decimal("0.00")
    by_person: list  # [{ person, pending, received }]


class ReimbursementMarkReceived(BaseModel):
    transaction_id: int
    received_at: Optional[date] = None


# =========================================================================
# FASE 3: ImportJob
# =========================================================================
class ImportJobResponse(BaseModel):
    id: int
    source: str
    file_name: Optional[str]
    status: str
    created_at: datetime
    synced_at: Optional[datetime]
    model_config = ConfigDict(from_attributes=True)

