from fastapi import FastAPI, Depends, HTTPException, Query, Request
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import Session
from pathlib import Path

from .database import SessionLocal, engine, Base
from . import models, schemas, crud, seed, migrate

# Cria tabelas (Fase 1) e executa migrações idempotentes (Fase 2)
Base.metadata.create_all(bind=engine)
migrate.run_migrations()

app = FastAPI(title="NexoFinance API", version="2.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

PROJECT_ROOT = Path(__file__).resolve().parents[2]
FRONTEND_DIR = PROJECT_ROOT / "frontend"

app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")


@app.on_event("startup")
def startup():
    db = SessionLocal()
    try:
        seed.seed_if_empty(db)
    finally:
        db.close()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


# =========================================================================
# Frontend / PWA
# =========================================================================
@app.get("/")
def root():
    return FileResponse(str(FRONTEND_DIR / "index.html"))


@app.get("/manifest.json")
def manifest():
    return FileResponse(str(PROJECT_ROOT / "manifest.json"))


@app.get("/sw.js")
def service_worker():
    return FileResponse(str(PROJECT_ROOT / "sw.js"), media_type="application/javascript")


# =========================================================================
# Contas
# =========================================================================
@app.get("/api/accounts", response_model=list[schemas.AccountResponse])
def list_accounts(db: Session = Depends(get_db)):
    return crud.get_accounts(db)


@app.post("/api/accounts", response_model=schemas.AccountResponse)
def create_account(account: schemas.AccountCreate, db: Session = Depends(get_db)):
    return crud.create_account(db, account)


# =========================================================================
# Categorias
# =========================================================================
@app.get("/api/categories", response_model=list[schemas.CategoryResponse])
def list_categories(db: Session = Depends(get_db)):
    return crud.get_categories(db)


@app.post("/api/categories", response_model=schemas.CategoryResponse)
def create_category(category: schemas.CategoryCreate, db: Session = Depends(get_db)):
    return crud.create_category(db, category)


# =========================================================================
# Cartões
# =========================================================================
@app.get("/api/credit-cards", response_model=list[schemas.CreditCardResponse])
def list_cards(db: Session = Depends(get_db)):
    return crud.get_credit_cards(db)


@app.post("/api/credit-cards", response_model=schemas.CreditCardResponse)
def create_card(card: schemas.CreditCardCreate, db: Session = Depends(get_db)):
    return crud.create_credit_card(db, card)


# =========================================================================
# Transações (Fase 1 + parcelamento Fase 2)
# =========================================================================
@app.get("/api/transactions", response_model=list[schemas.TransactionResponse])
def list_transactions(
    db: Session = Depends(get_db),
    month: str | None = Query(None),
    type: str | None = Query(None),
    search: str | None = Query(None),
    status: str | None = Query(None),
):
    return crud.get_transactions(
        db, month=month, type=type, search=search, status=status
    )


@app.post("/api/transactions", response_model=schemas.TransactionResponse)
def create_transaction(tx: schemas.TransactionCreate, db: Session = Depends(get_db)):
    if tx.total_installments and tx.total_installments > 1:
        _, group, created = crud.create_transaction_with_installments(db, tx)
        return schemas.TransactionResponse.model_validate(created[0])
    return crud.create_transaction(db, tx)


def _resolve_scope(scope_query: str | None, request_scope_header: str | None) -> str:
    scope = request_scope_header or scope_query or "current"
    if scope not in ("current", "future", "all"):
        raise HTTPException(status_code=400, detail="scope inválido: current, future ou all")
    return scope


@app.put("/api/transactions/{tx_id}", response_model=schemas.TransactionResponse)
def update_transaction(
    tx_id: int,
    tx: schemas.TransactionCreate,
    scope: str | None = Query(None, description="current | future | all"),
    request: Request = None,
    db: Session = Depends(get_db),
):
    scope_header = None
    try:
        scope_header = request.headers.get("x-scope") if request else None
    except Exception:
        pass
    scope = _resolve_scope(scope, scope_header)
    db_tx = crud.get_transaction(db, tx_id)
    if not db_tx:
        raise HTTPException(status_code=404, detail="Lançamento não encontrado")
    return crud.update_transaction(db, db_tx, tx, scope=scope)


@app.delete("/api/transactions/{tx_id}")
def delete_transaction(
    tx_id: int,
    scope: str | None = Query(None, description="current | future | all"),
    request: Request = None,
    db: Session = Depends(get_db),
):
    scope_header = None
    try:
        scope_header = request.headers.get("x-scope") if request else None
    except Exception:
        pass
    scope = _resolve_scope(scope, scope_header)
    db_tx = crud.get_transaction(db, tx_id)
    if not db_tx:
        raise HTTPException(status_code=404, detail="Lançamento não encontrado")
    crud.delete_transaction(db, db_tx, scope=scope)
    return {"ok": True}


@app.patch("/api/transactions/{tx_id}/toggle-paid", response_model=schemas.TransactionResponse)
def toggle_paid(tx_id: int, db: Session = Depends(get_db)):
    tx = crud.toggle_paid_status(db, tx_id)
    if not tx:
        raise HTTPException(status_code=404, detail="Lançamento não encontrado")
    return tx


# =========================================================================
# Grupos de parcelamento
# =========================================================================
@app.get("/api/installment-groups", response_model=list[schemas.InstallmentGroupResponse])
def list_installment_groups(
    db: Session = Depends(get_db), card_id: int | None = Query(None)
):
    return crud.get_installment_groups(db, card_id=card_id)


@app.get(
    "/api/installment-groups/{group_id}",
    response_model=schemas.InstallmentGroupWithTransactions,
)
def get_installment_group(group_id: int, db: Session = Depends(get_db)):
    group = crud.get_installment_group(db, group_id)
    if not group:
        raise HTTPException(status_code=404, detail="Grupo de parcelamento não encontrado")
    return group


# =========================================================================
# Faturas dos cartões (Fase 2)
# =========================================================================
@app.get("/api/dashboard/card-bills", response_model=list[schemas.CardBill])
def card_bills(db: Session = Depends(get_db)):
    return crud.get_card_bills(db)


# =========================================================================
# Comprometimento futuro (Fase 2)
# =========================================================================
@app.get(
    "/api/dashboard/future-commitment",
    response_model=list[schemas.FutureCommitment],
)
def future_commitment(
    db: Session = Depends(get_db), months: int = Query(6, ge=1, le=12)
):
    return crud.get_future_commitment(db, months=months)


# =========================================================================
# Projeção de fluxo de caixa (Fase 2)
# =========================================================================
@app.get("/api/dashboard/cash-flow-projection", response_model=schemas.CashFlowProjection)
def cash_flow_projection(
    db: Session = Depends(get_db), days: int = Query(30, ge=1, le=90)
):
    return crud.get_cash_flow_projection(db, days=days)


# =========================================================================
# Orçamento por categoria / envelopes (Fase 2)
# =========================================================================
@app.get("/api/budgets", response_model=list[schemas.BudgetWithSpending])
def list_budgets(
    db: Session = Depends(get_db), month: str | None = Query(None)
):
    return crud.get_budget_spending(db, month=month)


@app.post("/api/budgets", response_model=schemas.BudgetResponse)
def create_budget(budget: schemas.BudgetCreate, db: Session = Depends(get_db)):
    return crud.create_budget(db, budget)


@app.put("/api/budgets/{budget_id}", response_model=schemas.BudgetResponse)
def update_budget(
    budget_id: int, data: schemas.BudgetCreate, db: Session = Depends(get_db)
):
    obj = crud.update_budget(db, budget_id, data)
    if not obj:
        raise HTTPException(status_code=404, detail="Orçamento não encontrado")
    return obj


@app.delete("/api/budgets/{budget_id}")
def delete_budget(budget_id: int, db: Session = Depends(get_db)):
    ok = crud.delete_budget(db, budget_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Orçamento não encontrado")
    return {"ok": True}


# =========================================================================
# Dashboard (Fase 1 atualizado + Fase 2)
# =========================================================================
@app.get("/api/dashboard/summary", response_model=schemas.DashboardSummary)
def dashboard_summary(db: Session = Depends(get_db)):
    return crud.get_dashboard_summary(db)


@app.get("/api/dashboard/expenses-by-category")
def expenses_by_category(db: Session = Depends(get_db), month: str | None = Query(None)):
    return crud.get_expenses_by_category(db, month=month)


@app.get("/api/dashboard/recent-transactions", response_model=list[schemas.TransactionResponse])
def recent_transactions(db: Session = Depends(get_db), limit: int = Query(5)):
    return crud.get_recent_transactions(db, limit=limit)
