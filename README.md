# Gestor Financeiro Pessoal — NexoFinance (Fase 3)

Gerenciador financeiro pessoal completo, moderno e responsivo, estilo app de banco digital. Funciona no Web e como PWA instalável no celular.

## Stack

| Camada | Tecnologia |
|--------|------------|
| **Backend** | Python 3.14 + FastAPI + SQLite + SQLAlchemy |
| **Frontend** | HTML5, Tailwind CSS (CDN), Chart.js, Lucide (ícones), vanilla JS |
| **PWA** | `manifest.json` + Service Worker (`sw.js`) com cache-first e IndexedDB offline |
| **Banco** | SQLite (`gestor.db`), migrações idempotentes |

## Estrutura de pastas

```
gestor_financeiro/
├── backend/
│   ├── requirements.txt
│   └── app/
│       ├── __init__.py
│       ├── main.py          # FastAPI + rotas + serve frontend/PWA
│       ├── database.py      # SQLAlchemy engine/session
│       ├── models.py        # Modelos (Fase 1, 2 e 3)
│       ├── schemas.py       # Pydantic schemas (Fase 1, 2 e 3)
│       ├── crud.py          # Regras de negócio e queries (Fase 1, 2 e 3)
│       ├── migrate.py       # Migrações idempotentes SQLite
│       └── seed.py          # Dados iniciais automáticos (apenas se DB vazio)
├── frontend/
│   ├── index.html           # SPA (Dashboard / Extrato / Cartões / Metas / Reembolsos)
│   ├── manifest.json        # PWA manifest
│   ├── css/style.css
│   └── js/app.js            # Aplicação SPA completa (Fase 1 + 2 + 3)
├── sw.js                    # Service Worker PWA (offline-first)
├── .gitignore
└── README.md
```

## Como rodar localmente

### 1. Crie e ative um ambiente virtual

```bash
cd /home/rmfacilities/Documentos/Programas/gestor_financeiro
python3 -m venv venv
source venv/bin/activate
```

### 2. Instale as dependências

```bash
pip install -r backend/requirements.txt
```

> **Nota:** o `requirements.txt` está sem versões fixas porque pydantic-core com pinagem falha no build do Rust/PyO3 no Python 3.14.

### 3. Rode o servidor

```bash
cd backend
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Acesse: **http://localhost:8000**

O banco SQLite (`gestor.db`) será criado na raiz do projeto. Na primeira execução, as **migrações idempotentes** rodam automaticamente e o **seed** popula o banco vazio com dados de exemplo (categorias, conta, cartão, lançamentos, orçamentos, caixinhas de provisão, regras de categorização e lançamento reembolsável).

> Se já tem um banco da Fase 1/2, as migrações evoluem o schema **sem apagar dados**.

---

## Funcionalidades

### Fase 1 (MVP)
| Tela | O que faz |
|------|-----------|
| **Início (Dashboard)** | Saldo atual, saldo livre previsto, receitas/despesas do mês, fatura dos cartões, gráfico donut de despesas por categoria e últimos 5 lançamentos |
| **Extrato** | Lista completa com filtros; editar, marcar como pago, excluir |
| **Cartões** | Aparência física, limite, uso, barra de progresso e disponível |
| **+ Novo lançamento** | Modal para receita ou despesa |
| **Privacidade** | Botão de olho oculta/mostra todos os valores (`R$ ••••`), salvo em `localStorage` |

### Fase 2
| Recurso | O que faz |
|---------|-----------|
| **Parcelamento** | Cria grupo de parcelas (ex.: 12×) no cartão, com resto na última parcela |
| **Escopo de edição/exclusão** | `current` | `future` | `all` para parcelas |
| **Faturas dos cartões** | Aberta / fechada com totais do ciclo |
| **Comprometimento futuro** | Próximos 3–6 meses, lista + gráfico de barras |
| **Fluxo de caixa** | Projeção 30/60/90 dias, saldo projetado, dias críticos |
| **Orçamento por categoria** | Teto mensal, barra de progresso, alerta (80%), sobra diária |

### Fase 3
| Recurso | O que faz |
|---------|-----------|
| **Caixinhas de Provisão** | Nome, valor alvo, data de vencimento, conta vinculada, cálculo automático do aporte mensal sugerido, botão "Aportar" e "Liquidar" |
| **Importação CSV/OFX** | Upload → pré-visualização → detecção de duplicidade (±1 dia, valor exato, descrição semelhante) → confirmação seletiva |
| **Regras de categorização** | Palavra-chave → categoria; sugestão automática na importação; opção de salvar como regra |
| **Reembolsos compartilháveis** | Campos `is_reimbursable`, `reimbursement_person`, `reimbursement_status`; excluídos dos totais pessoais por padrão; lista "A Receber" com marcação de recebido em 1 clique |
| **Offline-first (PWA)** | Service Worker cacheia shell estático; IndexedDB guarda lançamentos feitos offline; sincronização automática quando volta ao online; indicador visual de pendência |

---

## Endpoints da API (REST)

### Base
```
GET  /api/saude                      # health check
GET  /api/accounts                   # contas
POST /api/accounts
GET  /api/categories                 # categorias
POST /api/categories
GET  /api/credit-cards               # cartões
POST /api/credit-cards
GET  /api/transactions               # lançamentos (filtros: month, type, status, search)
POST /api/transactions               # inclui total_installments para parcelar
PUT  /api/transactions/{id}          # header X-Scope: current|future|all
DELETE /api/transactions/{id}
PATCH /api/transactions/{id}/toggle-paid
PATCH /api/transactions/{id}/reimburse
```

### Fase 2
```
GET  /api/dashboard/summary
GET  /api/dashboard/card-bills
GET  /api/dashboard/future-commitment?months=6
GET  /api/dashboard/cash-flow-projection?days=30
GET  /api/dashboard/expenses-by-category?month=YYYY-MM
GET  /api/dashboard/recent-transactions?limit=5
GET  /api/installment-groups
GET  /api/installment-groups/{id}
GET  /api/budgets?month=YYYY-MM
POST /api/budgets
PUT  /api/budgets/{id}
DELETE /api/budgets/{id}
```

### Fase 3
```
# Caixinhas de provisão
GET    /api/provision-caixas?status=active
POST   /api/provision-caixas
PUT    /api/provision-caixas/{id}
DELETE /api/provision-caixas/{id}
POST   /api/provision-caixas/{id}/aportar   { amount }
POST   /api/provision-caixas/{id}/liquidar

# Regras de categorização
GET    /api/categorization-rules?active_only=true
POST   /api/categorization-rules           { keyword, category_id, is_active }
PUT    /api/categorization-rules/{id}
DELETE /api/categorization-rules/{id}
GET    /api/categorization-rules/suggest?description=...

# Importação de extrato
POST   /api/import/preview?source=csv\|ofx   (multipart file)  -> preview + duplicidade
POST   /api/import/commit                    { job_id, item_ids[] }
GET    /api/import/jobs

# Reembolsos
GET    /api/reimbursement/summary          # total a receber por pessoa
GET    /api/reimbursement/transactions     # lançamentos reembolsáveis
PATCH  /api/reimbursement/{id}/received    { received_at }
```

---

## Design

- **Tema escuro:** fundo `#0B1120`, cards `#1E293B`, bordas `#334155`, cantos `rounded-2xl`
- **Fonte Inter** com `tabular-nums` para alinhamento perfeito de valores em R$
- **Cores funcionais:** esmeralda `#10B981` (receita), coral `#F43F5E` (despesa), âmbar `#F59E0B` (alerta/provisão), índigo `#6366F1` (destaques)
- **Layout web:** menu lateral esquerdo + bento grid no dashboard
- **Layout mobile:** navegação fixa inferior (4 abas) + botão flutuante (+)

---

## PWA / Offline-first

1. Instale como PWA: Chrome/Edge no celular → "Adicionar à tela inicial".
2. O Service Worker (`sw.js`) cacheia o shell estático (HTML, CSS, JS, ícones) — o app abre instantaneamente mesmo sem internet.
3. Lançamentos criados offline são salvos localmente (IndexedDB) e exibidos com o indicador **"1 lançamento pendente de sincronização"** no cabeçalho.
4. Ao voltar online, a sincronização acontece automaticamente.

### Como testar a fila offline (DevTools)

1. Abra o app no navegador.
2. Abra o **DevTools** → aba **Network** → marque **Offline**.
3. Crie um novo lançamento no app (ex.: "Compra offline R$ 50").
4. O lançamento aparecerá na lista e o cabeçalho mostrará o indicador de sincronização pendente.
5. Desmarque **Offline** no DevTools (volte ao online).
6. Aguarde alguns segundos — o lançamento será enviado para a API e o indicador sumirá.

---

## Checklist rápido de validação (Fase 3)

- [ ] **Caixinha de provisão:** criar, aportar (barra avança), liquidar (status muda), aporte mensal sugerido calculado corretamente.
- [ ] **Importação CSV:** enviar arquivo com `data;descricao;valor;tipo`, ver pré-visualização, marcar duplicatas em amarelo, confirmar itens selecionados.
- [ ] **Regra de categorização:** criar regra `POSTO → Transporte`, importar item com "POSTO" na descrição, ver sugestão aplicada.
- [ ] **Reembolso:** criar despesa marcada como reembolsável (pessoa "Empresa"), ver no card "A Receber", marcar como recebido, valor sair da lista pendente.
- [ ] **Totais sem reembolsáveis:** despesas reembolsáveis não entram no gráfico de despesas nem no orçamento (alternar filtro "Incluir reembolsáveis" se necessário).
- [ ] **Offline:** ativar "Offline" no DevTools, criar lançamento, ver indicador de pendência, voltar online, ver sincronização automática.
- [ ] **Migração idempotente:** rodar o servidor sobre um banco existente da Fase 1/2 sem perda de dados.
