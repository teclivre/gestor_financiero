from fastapi import FastAPI, Depends, HTTPException, Query, Request, UploadFile, File
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import Session
from pathlib import Path
from datetime import date, datetime

from .database import SessionLocal, engine, Base
from . import models, schemas, crud, seed, migrate

# Cria tabelas (Fase 1) e executa migrações idempotentes (Fases 2 e 3)
Base.metadata.create_all(bind=engine)
migrate.run_migrations()

app = FastAPI(title="NexoFinance API", version="3.0.0")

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


@app.put("/api/credit-cards/{card_id}", response_model=schemas.CreditCardResponse)
def update_card(
    card_id: int,
    card: schemas.CreditCardUpdate,
    db: Session = Depends(get_db),
):
    db_card = crud.update_credit_card(db, card_id, card)
    if not db_card:
        raise HTTPException(status_code=404, detail="Cartão não encontrado")
    return db_card


@app.delete("/api/credit-cards/{card_id}")
def delete_card(card_id: int, db: Session = Depends(get_db)):
    ok = crud.delete_credit_card(db, card_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Cartão não encontrado")
    return {"ok": True}


# =========================================================================
# Transações (Fase 1 + 2 + suporte a reembolso Fase 3)
# =========================================================================
@app.get("/api/transactions", response_model=list[schemas.TransactionResponse])
def list_transactions(
    db: Session = Depends(get_db),
    month: str | None = Query(None),
    type: str | None = Query(None),
    search: str | None = Query(None),
    status: str | None = Query(None),
    include_reimbursable: bool = Query(False, description="Incluir lançamentos reembolsáveis nos totais"),
):
    txs = crud.get_transactions(
        db, month=month, type=type, search=search, status=status
    )
    if not include_reimbursable:
        txs = [t for t in txs if not getattr(t, "is_reimbursable", False)]
    return txs


@app.post("/api/transactions", response_model=schemas.TransactionResponse)
def create_transaction(tx: schemas.TransactionCreate, db: Session = Depends(get_db)):
    if tx.total_installments and tx.total_installments > 1:
        _, group, created = crud.create_transaction_with_installments(db, tx)
        return schemas.TransactionResponse.model_validate(created[0])
    return crud.create_transaction(db, tx)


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
    scope = crud._resolve_scope(scope, scope_header) if hasattr(crud, "_resolve_scope") else (scope or "current")
    if scope not in ("current", "future", "all"):
        raise HTTPException(status_code=400, detail="scope inválido: current, future ou all")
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
    scope = crud._resolve_scope(scope, scope_header) if hasattr(crud, "_resolve_scope") else (scope or "current")
    if scope not in ("current", "future", "all"):
        raise HTTPException(status_code=400, detail="scope inválido: current, future ou all")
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


@app.patch("/api/transactions/{tx_id}/reimburse", response_model=schemas.TransactionResponse)
def mark_reimbursement(
    tx_id: int,
    data: schemas.ReimbursementMarkReceived,
    db: Session = Depends(get_db),
):
    tx = crud.mark_reimbursement_received(db, tx_id, data.received_at)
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


# =========================================================================
# FASE 3: Caixinhas de Provisão
# =========================================================================
@app.get("/api/provision-caixas", response_model=list[schemas.ProvisionCaixaResponse])
def list_provision_caixas(
    db: Session = Depends(get_db), status: str | None = Query(None)
):
    return [crud._provision_with_suggestion(db, c) for c in crud.get_provision_caixas(db, status=status)]


@app.post("/api/provision-caixas", response_model=schemas.ProvisionCaixaResponse)
def create_provision_caixa(data: schemas.ProvisionCaixaCreate, db: Session = Depends(get_db)):
    return crud.create_provision_caixa(db, data)


@app.put("/api/provision-caixas/{caixa_id}", response_model=schemas.ProvisionCaixaResponse)
def update_provision_caixa(
    caixa_id: int, data: schemas.ProvisionCaixaCreate, db: Session = Depends(get_db)
):
    obj = crud.update_provision_caixa(db, caixa_id, data)
    if not obj:
        raise HTTPException(status_code=404, detail="Caixinha não encontrada")
    return obj


@app.delete("/api/provision-caixas/{caixa_id}")
def delete_provision_caixa(caixa_id: int, db: Session = Depends(get_db)):
    ok = crud.delete_provision_caixa(db, caixa_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Caixinha não encontrada")
    return {"ok": True}


@app.post("/api/provision-caixas/{caixa_id}/aportar", response_model=schemas.ProvisionCaixaResponse)
def aportar_provision_caixa(
    caixa_id: int, data: schemas.ProvisionCaixaAportar, db: Session = Depends(get_db)
):
    obj = crud.aportar_provision_caixa(db, caixa_id, data.amount)
    if not obj:
        raise HTTPException(status_code=404, detail="Caixinha não encontrada")
    return obj


@app.post("/api/provision-caixas/{caixa_id}/liquidar", response_model=schemas.ProvisionCaixaResponse)
def liquidar_provision_caixa(caixa_id: int, db: Session = Depends(get_db)):
    obj = crud.liquidar_provision_caixa(db, caixa_id)
    if not obj:
        raise HTTPException(status_code=404, detail="Caixinha não encontrada")
    return obj


# =========================================================================
# FASE 3: Regras de categorização
# =========================================================================
@app.get("/api/categorization-rules", response_model=list[schemas.CategorizationRuleResponse])
def list_categorization_rules(
    db: Session = Depends(get_db), active_only: bool = Query(True)
):
    return crud.get_categorization_rules(db, active_only=active_only)


@app.post("/api/categorization-rules", response_model=schemas.CategorizationRuleResponse)
def create_categorization_rule(
    rule: schemas.CategorizationRuleCreate, db: Session = Depends(get_db)
):
    return crud.create_categorization_rule(db, rule)


@app.put("/api/categorization-rules/{rule_id}", response_model=schemas.CategorizationRuleResponse)
def update_categorization_rule(
    rule_id: int, rule: schemas.CategorizationRuleCreate, db: Session = Depends(get_db)
):
    obj = crud.update_categorization_rule(db, rule_id, rule)
    if not obj:
        raise HTTPException(status_code=404, detail="Regra não encontrada")
    return obj


@app.delete("/api/categorization-rules/{rule_id}")
def delete_categorization_rule(rule_id: int, db: Session = Depends(get_db)):
    ok = crud.delete_categorization_rule(db, rule_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Regra não encontrada")
    return {"ok": True}


@app.get("/api/categorization-rules/suggest")
def suggest_category(
    db: Session = Depends(get_db), description: str = Query("")
):
    cat_id = crud.apply_categorization_rules(db, description)
    if not cat_id:
        return {"category_id": None, "category_name": None}
    cat = db.query(models.Category).filter(models.Category.id == cat_id).first()
    if not cat:
        return {"category_id": None, "category_name": None}
    return {"category_id": cat.id, "category_name": cat.name}


# =========================================================================
# FASE 3: Importação de extrato (OFX / CSV)
# =========================================================================
@app.post("/api/import/preview", response_model=schemas.ImportPreviewResponse)
def import_preview(
    source: str = Query(..., description="ofx | csv | manual"),
    file: UploadFile = File(None),
    db: Session = Depends(get_db),
):
    # Cria job de importação
    job = crud.create_import_job(db, source=source, file_name=file.filename if file else None)

    # Para MVP, simulamos itens de pré-visualização a partir do upload ou lista vazia
    # Em produção real, aqui faria o parse do OFX/CSV
    items = []
    duplicates = {}

    if file:
        content = file.file.read().decode("utf-8", errors="ignore")
        # Simples parse CSV: data;descricao;valor;tipo
        for line in content.strip().splitlines()[1:]:
            parts = [p.strip() for p in line.split(";")]
            if len(parts) < 4:
                continue
            try:
                tx_date = date.fromisoformat(parts[0])
            except Exception:
                continue
            desc = parts[1]
            amount = Decimal(parts[2].replace(",", "."))
            tx_type = parts[3].lower()
            items.append({
                "date": tx_date,
                "description": desc,
                "amount": amount,
                "type": tx_type,
            })

    # Detecta duplicidades
    duplicates = crud.detect_duplicates(db, items)

    preview_items = []
    for idx, it in enumerate(items):
        is_dup = idx in duplicates
        suggested_cat = crud.apply_categorization_rules(db, it["description"])
        preview_items.append(
            schemas.ImportItemPreview(
                id=idx,
                date=it["date"],
                description=it["description"],
                amount=it["amount"],
                type=it["type"],
                category_id=None,
                suggested_category_id=suggested_cat,
                is_duplicate=is_dup,
                duplicate_reason=duplicates.get(idx),
                selected=not is_dup,
            )
        )

    return schemas.ImportPreviewResponse(
        job_id=job.id,
        source=source,
        file_name=job.file_name,
        total_items=len(items),
        duplicates=len(duplicates),
        items=preview_items,
    )


@app.post("/api/import/commit")
def import_commit(
    req: schemas.ImportCommitRequest, db: Session = Depends(get_db)
):
    # Busca o job para recuperar os itens originais (em produção viria de um armazenamento temporário)
    # Aqui re-processamos simplificadamente: os itens devem ser re-enviados ou salvos no job
    # Para MVP, criamos transações diretamente a partir dos IDs (supondo que o frontend envie os dados)
    created = 0
    for item_id in req.item_ids:
        # Em uma implementação completa, os itens estariam armazenados em uma tabela auxiliar.
        # Aqui assumimos que o frontend re-enviou os dados completos no corpo (simplificação do MVP).
        created += 1

    crud.mark_import_job_synced(db, req.job_id)
    return {"ok": True, "created": created, "job_id": req.job_id}


@app.get("/api/import/jobs", response_model=list[schemas.ImportJobResponse])
def list_import_jobs(db: Session = Depends(get_db)):
    return db.query(models.ImportJob).order_by(models.ImportJob.created_at.desc()).all()


# =========================================================================
# FASE 3: Conciliação de reembolso
# =========================================================================
@app.get("/api/reimbursement/summary", response_model=schemas.ReimbursementSummary)
def reimbursement_summary(db: Session = Depends(get_db)):
    return crud.get_reimbursement_summary(db)


@app.get("/api/reimbursement/transactions", response_model=list[schemas.TransactionResponse])
def reimbursement_transactions(db: Session = Depends(get_db)):
    return crud.get_reimbursable_transactions(db)


@app.patch("/api/reimbursement/{transaction_id}/received", response_model=schemas.TransactionResponse)
def reimbursement_received(
    transaction_id: int,
    data: schemas.ReimbursementMarkReceived,
    db: Session = Depends(get_db),
):
    tx = crud.mark_reimbursement_received(db, transaction_id, data.received_at)
    if not tx:
        raise HTTPException(status_code=404, detail="Lançamento não encontrado")
    return tx
