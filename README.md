# Gestor Financeiro Pessoal — Fase 1 (MVP)

Gerenciador financeiro pessoal completo, moderno e responsivo, estilo app de banco digital. Funciona no Web e como PWA no celular.

## Stack

- **Backend:** Python + FastAPI + SQLite + SQLAlchemy
- **Frontend:** HTML5, Tailwind CSS (CDN), Alpine.js (reatividade), Chart.js (gráficos), Lucide (ícones)
- **PWA:** `manifest.json` + Service Worker (`sw.js`)

## Estrutura de pastas

```
gestor_financeiro/
├── backend/
│   ├── requirements.txt
│   └── app/
│       ├── __init__.py
│       ├── main.py          # App FastAPI + rotas + serve frontend
│       ├── database.py      # SQLAlchemy engine/session
│       ├── models.py        # Modelos: Conta, Categoria, Cartao, Lancamento
│       ├── schemas.py       # Pydantic schemas
│       ├── crud.py          # Regras de negócio e queries
│       └── seed.py          # Dados iniciais automáticos
├── frontend/
│   ├── index.html           # SPA (Dashboard / Extrato / Cartões)
│   ├── manifest.json        # PWA manifest
│   ├── css/style.css
│   ├── js/api.js            # Chamadas à API
│   ├── js/app.js            # Estado Alpine.js
│   ├── js/charts.js         # Gráfico donut Chart.js
│   └── js/privacy.js        # Botão olho (localStorage)
├── sw.js                    # Service Worker PWA
├── .env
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

### 3. Rode o servidor

```bash
cd backend
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Acesse: **http://localhost:8000**

O banco SQLite (`gestor.db`) será criado automaticamente na pasta `backend/`, junto com os dados de seed (categorias, conta, cartão e lançamentos de exemplo).

## Funcionalidades da Fase 1

| Tela | O que faz |
|------|-----------|
| **Início (Dashboard)** | Saldo atual, saldo livre previsto, receitas/despesas do mês, fatura dos cartões, gráfico donut de despesas por categoria e últimos 5 lançamentos |
| **Extrato** | Lista completa com filtro por mês, tipo, status e busca; editar, marcar como pago e excluir |
| **Cartões** | Cartões com aparência física, limite, fatura atual e barra de progresso de uso do limite |
| **+ Novo lançamento** | Modal/Bottom Sheet ágil para receita ou despesa em poucos segundos |
| **Privacidade** | Botão de olho no cabeçalho oculta/mostra todos os valores (`R$ ••••`), salvo em `localStorage` |

## Design

- Tema escuro: fundo `#0B1120`, cards `#1E293B`, bordas `#334155`, cantos `rounded-2xl`
- Fonte **Inter** com `tabular-nums` para alinhamento perfeito de valores em R$
- Cores: esmeralda `#10B981` (receita), coral `#F43F5E` (despesa), índigo `#6366F1` (destaques)
- Layout web: menu lateral esquerdo + bento grid
- Layout mobile: navegação fixa inferior (4 abas) + botão flutuante (+)

## PWA

O aplicativo é instalável como PWA. No Chrome/Edge no celular, use "Adicionar à tela inicial". O service worker armazena em cache os assets estáticos.
