from sqlalchemy import Column, Integer, String, Numeric, Date, DateTime, ForeignKey, Boolean, func
from sqlalchemy.orm import relationship, declarative_base
from decimal import Decimal

from .database import Base


class Account(Base):
    __tablename__ = "accounts"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(120), nullable=False)
    type = Column(String(30), default="checking")
    balance = Column(Numeric(12, 2), default=Decimal("0.00"), nullable=False)
    color = Column(String(20), default="#6366F1")
    icon = Column(String(50), default="banknote")
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    transactions = relationship("Transaction", back_populates="account")


class Category(Base):
    __tablename__ = "categories"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(120), nullable=False)
    type = Column(String(20), nullable=False)
    icon = Column(String(50), default="tag")
    color = Column(String(20), default="#94A3B8")
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    transactions = relationship("Transaction", back_populates="category")


class CreditCard(Base):
    __tablename__ = "credit_cards"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(120), nullable=False)
    last_four = Column(String(4), nullable=False)
    limit = Column(Numeric(12, 2), nullable=False)
    closing_day = Column(Integer, default=10)
    due_day = Column(Integer, default=20)
    current_balance = Column(Numeric(12, 2), default=Decimal("0.00"), nullable=False)
    color = Column(String(20), default="#6366F1")
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class Transaction(Base):
    __tablename__ = "transactions"
    id = Column(Integer, primary_key=True, index=True)
    type = Column(String(20), nullable=False)
    amount = Column(Numeric(12, 2), nullable=False)
    date = Column(Date, nullable=False)
    description = Column(String(200), nullable=False)
    category_id = Column(Integer, ForeignKey("categories.id"), nullable=True)
    account_id = Column(Integer, ForeignKey("accounts.id"), nullable=True)
    credit_card_id = Column(Integer, ForeignKey("credit_cards.id"), nullable=True)
    status = Column(String(20), default="paid")
    notes = Column(String(500), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())

    # Parcelamento (coluna sem FK no SQLite; join feito via primaryjoin)
    installment_group_id = Column(Integer, nullable=True)
    installment_number = Column(Integer, nullable=True)
    total_installments = Column(Integer, nullable=True)

    # FASE 3: Conciliação de reembolso
    is_reimbursable = Column(Integer, default=0)  # boolean
    reimbursement_person = Column(String(120), nullable=True)
    reimbursement_status = Column(String(20), default="none")  # none | pending | received
    reimbursed_at = Column(DateTime(timezone=True), nullable=True)

    category = relationship("Category", back_populates="transactions")
    account = relationship("Account", back_populates="transactions")
    credit_card = relationship("CreditCard", back_populates="transactions")
    installment_group = relationship(
        "InstallmentGroup",
        back_populates="transactions",
        primaryjoin="foreign(Transaction.installment_group_id) == InstallmentGroup.id",
        remote_side="InstallmentGroup.id",
    )


class ProvisionCaixa(Base):
    __tablename__ = "provision_caixas"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(160), nullable=False)
    target_amount = Column(Numeric(12, 2), nullable=False)
    reserved_amount = Column(Numeric(12, 2), default=Decimal("0.00"), nullable=False)
    due_date = Column(Date, nullable=False)
    account_id = Column(Integer, ForeignKey("accounts.id"), nullable=True)
    status = Column(String(20), default="active")  # active | liquidated | closed
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())

    account = relationship("Account", back_populates="provision_caixas")


class CategorizationRule(Base):
    __tablename__ = "categorization_rules"
    id = Column(Integer, primary_key=True, index=True)
    keyword = Column(String(160), nullable=False)
    category_id = Column(Integer, ForeignKey("categories.id"), nullable=False)
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    category = relationship("Category")


class ImportJob(Base):
    __tablename__ = "import_jobs"
    id = Column(Integer, primary_key=True, index=True)
    source = Column(String(20), nullable=False)  # ofx | csv | manual
    file_name = Column(String(260), nullable=True)
    status = Column(String(20), default="pending")  # pending | synced | error
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    synced_at = Column(DateTime(timezone=True), nullable=True)


# Relacionamentos adicionais
Account.provision_caixas = relationship(
    "ProvisionCaixa", back_populates="account", cascade="all, delete-orphan"
)
Category.categorization_rules = relationship(
    "CategorizationRule", back_populates="category"
)


class InstallmentGroup(Base):
    __tablename__ = "installment_groups"
    id = Column(Integer, primary_key=True, index=True)
    description = Column(String(200), nullable=False)
    card_id = Column(Integer, ForeignKey("credit_cards.id"), nullable=False)
    total_installments = Column(Integer, nullable=False)
    first_due_date = Column(Date, nullable=False)
    total_amount = Column(Numeric(12, 2), nullable=False)
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    credit_card = relationship("CreditCard", back_populates="installment_groups")
    transactions = relationship(
        "Transaction",
        back_populates="installment_group",
        primaryjoin="foreign(Transaction.installment_group_id) == InstallmentGroup.id",
    )


class Budget(Base):
    __tablename__ = "budgets"
    id = Column(Integer, primary_key=True, index=True)
    category_id = Column(Integer, ForeignKey("categories.id"), nullable=False)
    month = Column(String(7), nullable=False)  # YYYY-MM
    limit_amount = Column(Numeric(12, 2), nullable=False)
    alert_pct = Column(Integer, default=80)
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    category = relationship("Category", back_populates="budgets")


# Relacionamentos adicionais em CreditCard
CreditCard.installment_groups = relationship(
    "InstallmentGroup", back_populates="credit_card", cascade="all, delete-orphan"
)
CreditCard.transactions = relationship(
    "Transaction", back_populates="credit_card"
)
Category.budgets = relationship("Budget", back_populates="category")
