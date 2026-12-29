/* =========================================================================
   NexoFinance — Aplicação SPA (vanilla JS)
   Fase 1 + Fase 2:
   - Dashboard, Extrato, Cartões, Metas (Orçamento)
   - Modal de novo lançamento + parcelamento no cartão
   - Edição/exclusão de parcela isolada ou todas futuras
   - Faturas dos cartões, comprometimento futuro, fluxo de caixa
   - Orçamento por categoria com barras de progresso e alerta
   - Privacidade (olho) com localStorage
   - Chart.js: donut, comprometimento futuro, fluxo de caixa
   ========================================================================= */

class NexoFinanceApp {
  constructor() {
    this.API = "/api";
    this.state = {
      view: "dashboard",
      accounts: [],
      categories: [],
      cards: [],
      transactions: [],
      bills: [],
      futureCommitment: [],
      budgets: [],
      privacy: localStorage.getItem("nf_privacy") === "true",
      editingId: null,
      cashflowDays: 30,
    };
    this.chart = null;
    this.chartFuture = null;
    this.chartCashflow = null;
    this.txType = "expense";
    this.cashflowInterval = null;
  }

  /* ------------------------------------------------------------------ Init */
  async init() {
    lucide.createIcons();
    await this.loadData();
    this.setupPrivacy();
    this.setupFilters();
    this.setupModal();
    this.setupBudgetModal();
    this.setupCashflowModal();
    this.setView("dashboard");

    const today = new Date().toISOString().split("T")[0];
    document.getElementById("txDate").value = today;
    document.getElementById("txInstallmentFirstDate").value = today;

    // Alterna tipo -> mostra/esconde parcelamento
    document.getElementById("txType").addEventListener("change", () => {
      // txType é controlado pelos botões; mantido para compatibilidade
    });
    document.getElementById("txAccount").addEventListener("change", (e) => {
      this.toggleInstallmentBox(e.target.value);
    });
    document.getElementById("btnTxExpense").addEventListener("click", () => {
      setTimeout(() => this.toggleInstallmentBox(document.getElementById("txAccount").value), 0);
    });
  }

  /* ------------------------------------------------------------------ API */
  async _fetch(path, opts = {}) {
    const res = await fetch(`${this.API}${path}`, {
      headers: { "Content-Type": "application/json", ...opts.headers },
      ...opts,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(text || `Erro ${res.status}`);
    }
    return res.json();
  }

  async loadData() {
    const [accounts, categories, cards, transactions] = await Promise.all([
      this._fetch("/accounts"),
      this._fetch("/categories"),
      this._fetch("/credit-cards"),
      this._fetch("/transactions"),
    ]);
    this.state.accounts = accounts;
    this.state.categories = categories;
    this.state.cards = cards;
    this.state.transactions = transactions;
    this.populateSelects();
    this.populateBudgetSelects();
  }

  async loadDashboardExtra() {
    const [bills, future, budgets] = await Promise.all([
      this._fetch("/dashboard/card-bills"),
      this._fetch("/dashboard/future-commitment?months=6"),
      this._fetch("/budgets?month=" + this.currentBudgetMonth()),
    ]);
    this.state.bills = bills;
    this.state.futureCommitment = future;
    this.state.budgets = budgets;
  }

  /* ------------------------------------------------------------------ Navegação */
  setView(view) {
    this.state.view = view;

    document.querySelectorAll(".view-section").forEach((s) => s.classList.add("hidden"));
    const section = document.getElementById(`view-${view}`);
    if (section) section.classList.remove("hidden");

    document.querySelectorAll('[data-nav]').forEach((item) => {
      const active = item.getAttribute("data-nav") === view;
      item.classList.toggle("bg-indigo-600/20", active);
      item.classList.toggle("text-indigo-400", active);
      item.classList.toggle("text-slate-300", !active);
      item.classList.toggle("text-slate-400", !active);
    });

    document.querySelectorAll(".mobile-nav-item").forEach((item) => {
      const active = item.getAttribute("data-nav") === view;
      item.classList.toggle("text-indigo-400", active);
      item.classList.toggle("text-slate-400", !active);
    });

    window.scrollTo(0, 0);

    if (view === "dashboard") this.renderDashboard();
    else if (view === "transactions") this.renderTransactions();
    else if (view === "cards") this.renderCards();
    else if (view === "goals") this.renderGoals();
  }

  setupNavigation() {
    // vinculado via onclick no HTML
  }

  /* ------------------------------------------------------------------ Privacidade (olho) */
  setupPrivacy() {
    const btn = document.getElementById("privacyBtn");
    const icon = btn.querySelector("i");
    const label = document.getElementById("privacyLabel");

    const apply = () => {
      btn.classList.toggle("text-coral-400", this.state.privacy);
      btn.classList.toggle("text-slate-400", !this.state.privacy);
      icon.setAttribute("data-lucide", this.state.privacy ? "eye-off" : "eye");
      lucide.createIcons({ nodes: [icon] });
      label.textContent = this.state.privacy ? "Mostrar valores" : "Ocultar valores";
      this.renderMoney();
      localStorage.setItem("nf_privacy", this.state.privacy);
    };

    btn.addEventListener("click", () => {
      this.state.privacy = !this.state.privacy;
      apply();
    });

    apply();
  }

  renderMoney() {
    document.querySelectorAll("[data-money-raw]").forEach((el) => {
      const raw = parseFloat(el.dataset.moneyRaw);
      el.textContent = this.state.privacy ? "R$ ••••" : formatMoney(raw);
    });
  }

  /* ------------------------------------------------------------------ Selects do modal */
  populateSelects() {
    const catSel = document.getElementById("txCategory");
    const accSel = document.getElementById("txAccount");
    catSel.innerHTML = "";
    accSel.innerHTML = '<option value="">Selecione…</option>';

    const cats = this.state.categories.filter((c) => c.type === this.txType);
    cats.forEach((c) => {
      const o = document.createElement("option");
      o.value = c.id;
      o.textContent = c.name;
      o.style.color = c.color || "#94A3B8";
      catSel.appendChild(o);
    });

    this.state.accounts.forEach((a) => {
      const o = document.createElement("option");
      o.value = `account:${a.id}`;
      o.textContent = a.name;
      accSel.appendChild(o);
    });

    this.state.cards.forEach((card) => {
      const o = document.createElement("option");
      o.value = `card:${card.id}`;
      o.textContent = `${card.name} (…${card.last_four})`;
      accSel.appendChild(o);
    });
  }

  populateBudgetSelects() {
    const sel = document.getElementById("budgetCategory");
    const monthSel = document.getElementById("budgetMonthSelect");
    sel.innerHTML = "";
    monthSel.innerHTML = "";

    const expenseCats = this.state.categories.filter((c) => c.type === "expense");
    expenseCats.forEach((c) => {
      const o = document.createElement("option");
      o.value = c.id;
      o.textContent = c.name;
      sel.appendChild(o);
    });

    // Últimos 6 meses + atual
    const now = new Date();
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      const label = d.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
      const o = document.createElement("option");
      o.value = key;
      o.textContent = label;
      monthSel.appendChild(o);
    }
    monthSel.value = now.toISOString().slice(0, 7);
  }

  currentBudgetMonth() {
    return document.getElementById("budgetMonthSelect").value;
  }

  /* ------------------------------------------------------------------ Parcelamento UI */
  toggleInstallmentBox(sel) {
    const box = document.getElementById("installmentBox");
    const isCard = sel && sel.startsWith("card:");
    const isExpense = this.txType === "expense";
    box.classList.toggle("hidden", !(isCard && isExpense));
    if (isCard && isExpense) {
      document.getElementById("txInstallmentFirstDate").value = document.getElementById("txDate").value;
    } else {
      document.getElementById("txInstallment").checked = false;
    }
  }

  /* ------------------------------------------------------------------ Modal novo lançamento */
  setupModal() {
    const form = document.getElementById("txForm");
    const btnIncome = document.getElementById("btnTxIncome");
    const btnExpense = document.getElementById("btnTxExpense");
    const txTypeInput = document.getElementById("txType");

    const setType = (type) => {
      this.txType = type;
      txTypeInput.value = type;
      btnIncome.className = `flex-1 py-2.5 rounded-xl text-xs font-semibold transition ${
        type === "income"
          ? "bg-indigo-600 text-white shadow-lg shadow-indigo-500/30"
          : "bg-[#334155] text-slate-300 hover:bg-[#475569]"
      }`;
      btnExpense.className = `flex-1 py-2.5 rounded-xl text-xs font-semibold transition ${
        type === "expense"
          ? "bg-indigo-600 text-white shadow-lg shadow-indigo-500/30"
          : "bg-[#334155] text-slate-300 hover:bg-[#475569]"
      }`;
      this.populateSelects();
      this.toggleInstallmentBox(document.getElementById("txAccount").value);
    };
    btnIncome.addEventListener("click", () => setType("income"));
    btnExpense.addEventListener("click", () => setType("expense"));

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const amountRaw = document.getElementById("txAmount").value.replace(",", ".");
      const isInstallment =
        document.getElementById("txInstallment") &&
        document.getElementById("txInstallment").checked;

      const payload = {
        type: this.txType,
        amount: parseFloat(amountRaw),
        date: document.getElementById("txDate").value,
        description: document.getElementById("txDescription").value.trim(),
        category_id: Number(document.getElementById("txCategory").value) || null,
        status: document.getElementById("txStatus").value,
      };

      const sel = document.getElementById("txAccount").value;
      if (sel.startsWith("account:")) {
        payload.account_id = Number(sel.split(":")[1]);
      } else if (sel.startsWith("card:")) {
        payload.credit_card_id = Number(sel.split(":")[1]);
      }

      if (isInstallment && payload.credit_card_id) {
        payload.total_installments = Number(document.getElementById("txInstallmentCount").value);
      }

      try {
        if (this.state.editingId) {
          await this._fetch(`/transactions/${this.state.editingId}`, {
            method: "PUT",
            body: JSON.stringify(payload),
          });
        } else {
          await this._fetch("/transactions", { method: "POST", body: JSON.stringify(payload) });
        }
        this.closeModal();
        await this.loadData();
        this.setView(this.state.view);
      } catch (err) {
        alert("Erro ao salvar: " + err.message);
      }
    });
  }

  openModal(tx = null) {
    const form = document.getElementById("txForm");
    form.reset();
    this.state.editingId = null;
    document.getElementById("txId").value = "";
    this.txType = "expense";
    document.getElementById("txType").value = "expense";
    document.getElementById("txInstallment").checked = false;
    document.getElementById("installmentBox").classList.add("hidden");

    if (tx) {
      this.state.editingId = tx.id;
      document.getElementById("txType").value = tx.type;
      this.txType = tx.type;
      document.getElementById("txAmount").value = tx.amount;
      document.getElementById("txDate").value = tx.date;
      document.getElementById("txDescription").value = tx.description;
      document.getElementById("txStatus").value = tx.status;
      document.getElementById("txCategory").value = tx.category_id || "";
      const accSel = document.getElementById("txAccount");
      if (tx.account_id) accSel.value = `account:${tx.account_id}`;
      else if (tx.credit_card_id) accSel.value = `card:${tx.credit_card_id}`;
      // Se for parcela, mostra opção de editar grupo
      if (tx.installment_group_id) {
        document.getElementById("modalTitle").textContent = "Editar parcela";
      }
    } else {
      document.getElementById("modalTitle").textContent = "Novo lançamento";
    }

    const setType = (type) => {
      this.txType = type;
      document.getElementById("txType").value = type;
      const bi = document.getElementById("btnTxIncome");
      const be = document.getElementById("btnTxExpense");
      bi.className = `flex-1 py-2.5 rounded-xl text-xs font-semibold transition ${
        type === "income" ? "bg-indigo-600 text-white shadow-lg shadow-indigo-500/30" : "bg-[#334155] text-slate-300 hover:bg-[#475569]"
      }`;
      be.className = `flex-1 py-2.5 rounded-xl text-xs font-semibold transition ${
        type === "expense" ? "bg-indigo-600 text-white shadow-lg shadow-indigo-500/30" : "bg-[#334155] text-slate-300 hover:bg-[#475569]"
      }`;
      this.populateSelects();
      this.toggleInstallmentBox(document.getElementById("txAccount").value);
    };
    setType(this.txType);

    document.getElementById("modalOverlay").classList.remove("hidden");
    document.getElementById("modal").classList.remove("hidden");
    document.getElementById("txAmount").focus();
  }

  closeModal() {
    document.getElementById("modalOverlay").classList.add("hidden");
    document.getElementById("modal").classList.add("hidden");
    this.state.editingId = null;
    document.getElementById("modalTitle").textContent = "Novo lançamento";
  }

  /* ------------------------------------------------------------------ Ações com scope (parcelamento) */
  async editTransactionWithScope(id) {
    const tx = this.state.transactions.find((t) => t.id === id);
    if (!tx) return;

    if (tx.installment_group_id) {
      const scope = prompt(
        "Esta parcela faz parte de um parcelamento.\n\nEscolha o escopo da edição:\n1 = apenas esta parcela\n2 = esta e todas as futuras\n3 = todas as parcelas\n\nDigite 1, 2 ou 3:",
        "1"
      );
      const map = { "1": "current", "2": "future", "3": "all" };
      if (!map[scope]) return;
      this.openModal(tx);
      // Após salvar, o frontend não sabe o scope; simplificamos: edita apenas a parcela aberta no modal.
      // Para escopo futuro/all, usamos a função direta abaixo.
      if (scope !== "1") {
        this.closeModal();
        await this.bulkEditInstallment(tx, map[scope]);
        return;
      }
    } else {
      this.openModal(tx);
      return;
    }
  }

  async bulkEditInstallment(tx, scope) {
    // Tela simplificada: edita valor/descrição para todas as parcelas do escopo
    const newAmount = prompt("Novo valor para cada parcela (R$):", tx.amount);
    if (newAmount === null) return;
    const amount = parseFloat(newAmount.replace(",", "."));
    if (!amount) return;

    const payload = {
      type: tx.type,
      amount: amount,
      date: tx.date,
      description: tx.description,
      category_id: tx.category_id,
      credit_card_id: tx.credit_card_id,
      status: tx.status,
    };

    try {
      await this._fetch(`/transactions/${tx.id}`, {
        method: "PUT",
        body: JSON.stringify(payload),
        headers: { "X-Scope": scope },
      });
      await this.loadData();
      this.setView(this.state.view);
    } catch (err) {
      alert("Erro ao editar parcelas: " + err.message);
    }
  }

  async deleteTransactionWithScope(id) {
    const tx = this.state.transactions.find((t) => t.id === id);
    if (!tx) return;

    let scope = "current";
    if (tx.installment_group_id) {
      const s = prompt(
        "Esta parcela faz parte de um parcelamento.\n\nEscolha o escopo da exclusão:\n1 = apenas esta parcela\n2 = esta e todas as futuras\n3 = todas as parcelas\n\nDigite 1, 2 ou 3:",
        "1"
      );
      const map = { "1": "current", "2": "future", "3": "all" };
      if (!map[s]) return;
      scope = map[s];
    }

    if (!confirm("Deseja mesmo excluir este lançamento?" + (scope !== "current" ? "\nIsso afetará parcelas futuras." : ""))) return;

    try {
      await this._fetch(`/transactions/${id}`, {
        method: "DELETE",
        headers: { "X-Scope": scope },
      });
      await this.loadData();
      this.setView(this.state.view);
    } catch (err) {
      alert("Erro ao excluir: " + err.message);
    }
  }

  async togglePaid(id) {
    const tx = this.state.transactions.find((t) => t.id === id);
    if (!tx) return;
    try {
      await this._fetch(`/transactions/${id}/toggle-paid`, { method: "PATCH" });
      await this.loadData();
      this.setView(this.state.view);
    } catch (err) {
      alert("Erro ao atualizar status: " + err.message);
    }
  }

  async deleteTransaction(id) {
    this.deleteTransactionWithScope(id);
  }

  /* ------------------------------------------------------------------ Dashboard */
  async renderDashboard() {
    try {
      await this.loadDashboardExtra();
      const [summary, byCat, recent] = await Promise.all([
        this._fetch("/dashboard/summary"),
        this._fetch("/dashboard/expenses-by-category"),
        this._fetch("/dashboard/recent-transactions?limit=5"),
      ]);

      this.setMoney("current-balance", summary.current_balance);
      this.setMoney("free-balance", summary.free_balance);
      this.setMoney("monthly-income", summary.monthly_income);
      this.setMoney("monthly-expense", summary.monthly_expense);

      this.renderDonut(byCat);
      this.renderCardsBills(summary);
      this.renderFutureCommitment();
      this.renderBudgetsSummary();
      this.renderRecent(recent);
    } catch (err) {
      console.error(err);
    }
  }

  setMoney(id, value) {
    const el = document.getElementById(id);
    if (!el) return;
    el.dataset.moneyRaw = value;
    el.textContent = this.state.privacy ? "R$ ••••" : formatMoney(value);
  }

  renderCardsBills(summary) {
    const list = document.getElementById("cardsBillsList");
    list.innerHTML = "";
    const bills = this.state.bills || [];
    if (bills.length === 0) {
      list.innerHTML = `<div class="p-4 text-center text-slate-500 text-sm">Sem cartões cadastrados.</div>`;
      return;
    }
    bills.forEach((b) => {
      const pct = 100; // fatura atual vs limite não vem no bill; usamos visual simples
      const isOverdue = b.status === "open" && new Date(b.period_end) < new Date();
      const el = document.createElement("div");
      el.className = "flex items-center justify-between p-3 rounded-xl bg-[#0B1120]/40 border border-[#334155]/40";
      el.innerHTML = `
        <div>
          <div class="text-xs font-medium text-slate-100">${this.esc(b.card_name)}</div>
          <div class="text-[10px] text-slate-500 tabular-nums">…${b.last_four} • ${formatDateBr(b.period_start)} a ${formatDateBr(b.period_end)}</div>
        </div>
        <div class="text-right">
          <div class="text-sm font-bold tabular-nums ${isOverdue ? "text-[#F43F5E]" : "text-slate-100"}" data-money-raw="${b.total}">${formatMoney(b.total)}</div>
          <div class="text-[10px] text-slate-500">${b.status === "open" ? "aberta" : "fechada"}</div>
        </div>
      `;
      list.appendChild(el);
    });
    this.renderMoney();
  }

  renderFutureCommitment() {
    const list = document.getElementById("futureCommitmentList");
    list.innerHTML = "";
    const data = this.state.futureCommitment || [];
    if (data.length === 0) {
      list.innerHTML = `<div class="p-3 text-center text-slate-500 text-sm">Sem dados futuros.</div>`;
    } else {
      data.forEach((c) => {
        const el = document.createElement("div");
        el.className = "flex justify-between items-center px-3 py-2 rounded-xl bg-[#0B1120]/30 border border-[#334155]/30";
        el.innerHTML = `
          <div class="text-xs font-medium text-slate-100">${c.month}</div>
          <div class="text-right">
            <div class="text-xs font-bold tabular-nums text-slate-100" data-money-raw="${c.total}">${formatMoney(c.total)}</div>
            <div class="text-[10px] text-slate-500">fatura ${formatMoney(c.estimated_bill)} + fixas ${formatMoney(c.fixed_expenses)}</div>
          </div>
        `;
        list.appendChild(el);
      });
      this.renderMoney();
      this.renderFutureChart(data);
    }
  }

  renderFutureChart(data) {
    const ctx = document.getElementById("chartFuture").getContext("2d");
    if (this.chartFuture) this.chartFuture.destroy();
    if (!data || data.length === 0) return;
    this.chartFuture = new Chart(ctx, {
      type: "bar",
      data: {
        labels: data.map((d) => d.month),
        datasets: [
          {
            label: "Comprometimento",
            data: data.map((d) => d.total),
            backgroundColor: "#6366F1",
            borderRadius: 4,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          y: { grid: { display: false }, ticks: { color: "#94A3B8", font: { size: 10 }, callback: (v) => formatMoney(v) } },
          x: { grid: { display: false }, ticks: { color: "#94A3B8", font: { size: 10 } } },
        },
        animation: { duration: 600 },
      },
    });
  }

  renderDonut(items) {
    const ctx = document.getElementById("chartDonut").getContext("2d");
    if (this.chart) this.chart.destroy();

    const labels = items.map((i) => i.category);
    const data = items.map((i) => i.total);
    const colors = items.map((i) => i.color);

    this.chart = new Chart(ctx, {
      type: "doughnut",
      data: {
        labels,
        datasets: [{ data, backgroundColor: colors, borderWidth: 0, hoverOffset: 24, spacing: 2 }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "78%",
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: "#1E293B",
            titleColor: "#F1F5F9",
            bodyColor: "#CBD5E1",
            titleFont: { size: 12, weight: "600" },
            bodyFont: { size: 12 },
            padding: 10,
            displayColors: false,
            callbacks: {
              label: (ctx) => {
                const total = ctx.dataset.data.reduce((a, b) => a + b, 0);
                const pct = total ? ((ctx.raw / total) * 100).toFixed(1) : 0;
                return `${ctx.label}: ${formatMoney(ctx.raw)} (${pct}%)`;
              },
            },
          },
        },
        animation: { duration: 800, easing: "easeOutQuart" },
      },
    });

    const legend = document.getElementById("chartLegend");
    legend.innerHTML = items
      .map(
        (i) => `
        <div class="flex items-center gap-2">
          <span class="w-3 h-3 rounded-full" style="background:${i.color}"></span>
          <span class="text-xs text-slate-300">${this.esc(i.category)}</span>
          <span class="text-xs font-bold text-slate-100 ml-auto tabular-nums" data-money-raw="${i.total}">${formatMoney(i.total)}</span>
        </div>
      `
      )
      .join("");
    this.renderMoney();
  }

  renderBudgetsSummary() {
    const list = document.getElementById("budgetsSummary");
    const empty = document.getElementById("budgetsEmpty");
    list.innerHTML = "";
    const budgets = this.state.budgets || [];
    if (budgets.length === 0) {
      list.classList.add("hidden");
      empty.classList.remove("hidden");
      return;
    }
    list.classList.remove("hidden");
    empty.classList.add("hidden");
    budgets.forEach((b) => {
      const pct = b.pct_used || 0;
      const color = pct >= 100 ? "#F43F5E" : pct >= (b.alert_pct || 80) ? "#F59E0B" : "#10B981";
      const el = document.createElement("div");
      el.className = "flex items-center justify-between gap-3";
      el.innerHTML = `
        <div class="flex-1 min-w-0">
          <div class="text-xs font-medium text-slate-100 truncate">${this.esc(b.category ? b.category.name : "Categoria")}</div>
          <div class="text-[10px] text-slate-500">${formatMoney(b.spent || 0)} / ${formatMoney(b.limit_amount)}</div>
        </div>
        <div class="w-24 h-1 bg-[#334155] rounded-full overflow-hidden">
          <div class="h-full" style="width:${Math.min(100, pct)}%; background:${color}"></div>
        </div>
        <div class="text-right w-20">
          <div class="text-xs font-bold tabular-nums ${pct >= (b.alert_pct || 80) ? "text-[#F59E0B]" : "text-slate-300"}" data-money-raw="${pct}">${pct.toFixed(0)}%</div>
        </div>
      `;
      list.appendChild(el);
    });
    this.renderMoney();
  }

  renderRecent(recent) {
    const list = document.getElementById("recentList");
    const empty = document.getElementById("recentEmpty");
    list.innerHTML = "";
    if (!recent || recent.length === 0) {
      list.classList.add("hidden");
      empty.classList.remove("hidden");
      return;
    }
    list.classList.remove("hidden");
    empty.classList.add("hidden");
    recent.forEach((t) => {
      const cat = t.category || { name: "Sem categoria", color: "#94A3B8", icon: "tag" };
      const isIncome = t.type === "income";
      const sign = isIncome ? "+" : "-";
      const color = isIncome ? "#10B981" : cat.color || "#94A3B8";
      const isInstallment = t.installment_group_id ? ` <span class="text-[10px] text-slate-500 ml-1">(${t.installment_number}/${t.total_installments})</span>` : "";
      const statusBadge = t.status === "pending"
        ? '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#F43F5E]/10 text-[#F43F5E] text-[10px] font-semibold border border-[#F43F5E]/20">Pendente</span>'
        : '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#10B981]/10 text-[#10B981] text-[10px] font-semibold border border-[#10B981]/20">Pago</span>';

      const el = document.createElement("div");
      el.className = "flex items-center gap-3 px-5 py-4";
      el.innerHTML = `
        <div class="w-9 h-9 rounded-xl flex items-center justify-center" style="background:${color}20; color:${color}">
          <i data-lucide="${cat.icon}" class="w-4 h-4"></i>
        </div>
        <div class="flex-1 min-w-0">
          <div class="text-sm font-medium text-slate-100 truncate">${this.esc(t.description)}${isInstallment}</div>
          <div class="text-xs text-slate-500 truncate">${this.esc(cat.name)}</div>
        </div>
        <div class="text-right hidden sm:block">
          <div class="text-sm font-bold tabular-nums text-slate-100" data-money-raw="${Math.abs(t.amount)}">${sign}${formatMoney(Math.abs(t.amount))}</div>
          <div class="text-xs text-slate-500">${formatDateBr(t.date)}</div>
        </div>
        ${statusBadge}
      `;
      list.appendChild(el);
    });
    lucide.createIcons({ nodes: list.querySelectorAll("[data-lucide]") });
  }

  /* ------------------------------------------------------------------ Extrato */
  setupFilters() {
    const inputs = ["txFilterMonth", "txFilterType", "txFilterStatus", "txFilterSearch"];
    inputs.forEach((id) => {
      document.getElementById(id).addEventListener("input", () => this.renderTransactions());
    });
    const now = new Date();
    document.getElementById("txFilterMonth").value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  }

  async renderTransactions() {
    const month = document.getElementById("txFilterMonth").value;
    const type = document.getElementById("txFilterType").value;
    const status = document.getElementById("txFilterStatus").value;
    const search = document.getElementById("txFilterSearch").value;

    const params = new URLSearchParams();
    if (month) params.set("month", month);
    if (type) params.set("type", type);
    if (status) params.set("status", status);
    if (search) params.set("search", search);

    const txs = await this._fetch(`/transactions?${params.toString()}`);
    this.state.transactions = txs;

    const tbody = document.getElementById("transactionsTableBody");
    const empty = document.getElementById("transactionsEmpty");
    tbody.innerHTML = "";

    if (!txs || txs.length === 0) {
      tbody.classList.add("hidden");
      empty.classList.remove("hidden");
      return;
    }
    tbody.classList.remove("hidden");
    empty.classList.add("hidden");

    txs.forEach((t) => {
      const cat = t.category || { name: "Sem categoria", color: "#94A3B8", icon: "tag" };
      const isIncome = t.type === "income";
      const amountColor = isIncome ? "#10B981" : "#F43F5E";
      const sign = isIncome ? "+" : "-";
      const isInstallment = t.installment_group_id
        ? ` <span class="text-[10px] text-slate-500 block">(${t.installment_number}/${t.total_installments})</span>`
        : "";

      const row = document.createElement("tr");
      row.className = "group hover:bg-[#334155]/30 transition";
      row.innerHTML = `
        <td class="px-5 py-4">
          <div class="flex items-center gap-3">
            <div class="w-8 h-8 rounded-xl flex items-center justify-center" style="background:${amountColor}20; color:${amountColor}">
              <i data-lucide="${cat.icon}" class="w-4 h-4"></i>
            </div>
            <div class="flex-1 min-w-0">
              <div class="text-sm font-medium text-slate-100 truncate">${this.esc(t.description)}${isInstallment}</div>
              <div class="text-xs text-slate-500 truncate">${this.esc(cat.name)}</div>
            </div>
          </div>
        </td>
        <td class="px-5 py-4 text-right">
          <span class="text-xs font-medium text-slate-300">${this.esc(cat.name)}</span>
        </td>
        <td class="px-5 py-4 text-right">
          <span class="text-xs text-slate-400">${t.account ? this.esc(t.account.name) : "—"}</span>
        </td>
        <td class="px-5 py-4 text-right">
          <span class="text-sm text-slate-300 tabular-nums">${formatDateBr(t.date)}</span>
        </td>
        <td class="px-5 py-4 text-right">
          <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-semibold border ${
            t.status === "pending"
              ? "bg-[#F43F5E]/10 text-[#F43F5E] border-[#F43F5E]/20"
              : "bg-[#10B981]/10 text-[#10B981] border-[#10B981]/20"
          }">${t.status === "pending" ? "Pendente" : "Pago"}</span>
        </td>
        <td class="px-5 py-4 text-right">
          <div class="text-sm font-bold tabular-nums" style="color:${amountColor}" data-money-raw="${Math.abs(t.amount)}">${sign}${formatMoney(Math.abs(t.amount))}</div>
        </td>
        <td class="px-5 py-4 text-right">
          <div class="flex items-center justify-end gap-2">
            <button onclick="app.editTransactionWithScope(${t.id})" class="p-2 text-slate-400 hover:text-indigo-400 transition" title="Editar">
              <i data-lucide="pencil" class="w-4 h-4"></i>
            </button>
            <button onclick="app.togglePaid(${t.id})" class="p-2 text-slate-400 hover:text-emerald-400 transition" title="Marcar como pago/pendente">
              <i data-lucide="${t.status === "paid" ? "check-circle-2" : "clock"}" class="w-4 h-4"></i>
            </button>
            <button onclick="app.deleteTransaction(${t.id})" class="p-2 text-slate-400 hover:text-coral-400 transition" title="Excluir">
              <i data-lucide="trash-2" class="w-4 h-4"></i>
            </button>
          </div>
        </td>
      `;
      tbody.appendChild(row);
    });
    lucide.createIcons({ nodes: tbody.querySelectorAll("[data-lucide]") });
    this.renderMoney();
  }

  /* ------------------------------------------------------------------ Cartões */
  async renderCards() {
    const grid = document.getElementById("cardsGrid");
    const empty = document.getElementById("cardsEmpty");
    grid.innerHTML = "";

    if (!this.state.cards || this.state.cards.length === 0) {
      grid.classList.add("hidden");
      empty.classList.remove("hidden");
      return;
    }
    grid.classList.remove("hidden");
    empty.classList.add("hidden");

    this.state.cards.forEach((card) => {
      const used = parseFloat(card.current_balance || 0);
      const limit = parseFloat(card.limit || 0);
      const pct = limit ? Math.min(100, (used / limit) * 100) : 0;
      const avail = limit - used;
      const color = card.color || "#6366F1";

      const el = document.createElement("div");
      el.className = "banking-card p-5 rounded-2xl border border-[#334155] relative overflow-hidden group";
      el.innerHTML = `
        <div class="card-glow"></div>
        <div class="relative z-10 flex justify-between items-start mb-6">
          <div class="flex items-center gap-1.5">
            <div class="card-chip"></div>
            <div class="w-8 h-2 bg-white/20 rounded ml-1"></div>
          </div>
          <div class="text-right">
            <div class="text-[10px] text-slate-400 uppercase tracking-wider mb-1">${this.esc(card.name)}</div>
            <div class="text-xs text-white/60 tabular-nums">•••• •••• •••• ${card.last_four}</div>
          </div>
        </div>

        <div class="relative z-10">
          <div class="flex justify-between mb-1">
            <span class="text-xs text-slate-400">Limite</span>
            <span class="text-xs text-slate-300 tabular-nums" data-money-raw="${limit}">${formatMoney(limit)}</span>
          </div>
          <div class="w-full progress-track my-2">
            <div class="progress-fill" style="width:${pct}%; background:${pct > 80 ? "#F43F5E" : color}"></div>
          </div>
          <div class="flex justify-between mb-4">
            <span class="text-xs text-slate-400">Usado</span>
            <span class="text-xs font-semibold text-slate-100 tabular-nums" data-money-raw="${used}">${formatMoney(used)}</span>
          </div>
          <div class="flex justify-between">
            <span class="text-xs text-slate-400">Disponível</span>
            <span class="text-xs font-semibold text-emerald-400 tabular-nums" data-money-raw="${avail}">${formatMoney(avail)}</span>
          </div>
        </div>

        <div class="absolute top-4 right-4 z-10 flex gap-1.5">
          <button onclick="app.editTransaction(null)" class="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-white transition" title="Detalhes">
            <i data-lucide="eye" class="w-4 h-4"></i>
          </button>
          <button onclick="app.openModal()" class="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-white transition" title="Editar cartão">
            <i data-lucide="pencil" class="w-4 h-4"></i>
          </button>
        </div>
      `;
      grid.appendChild(el);
    });
    lucide.createIcons();
    this.renderMoney();
  }

  /* ------------------------------------------------------------------ Metas / Orçamento */
  async renderGoals() {
    await this.loadDashboardExtra(); // recarrega orçamentos do mês selecionado
    this.renderBudgetsList();
  }

  renderBudgetsList() {
    const list = document.getElementById("budgetsList");
    const empty = document.getElementById("budgetsEmpty");
    list.innerHTML = "";
    const budgets = this.state.budgets || [];
    if (budgets.length === 0) {
      list.classList.add("hidden");
      empty.classList.remove("hidden");
      return;
    }
    list.classList.remove("hidden");
    empty.classList.add("hidden");

    budgets.forEach((b) => {
      const pct = b.pct_used || 0;
      const color = pct >= 100 ? "#F43F5E" : pct >= (b.alert_pct || 80) ? "#F59E0B" : "#10B981";
      const remaining = (b.remaining || 0);
      const el = document.createElement("div");
      el.className = "banking-card p-5 rounded-2xl border border-[#334155]";
      el.innerHTML = `
        <div class="flex items-center justify-between mb-3">
          <div class="flex items-center gap-2">
            <div class="w-7 h-7 rounded-xl flex items-center justify-center" style="background:${color}20; color:${color}">
              <i data-lucide="${(b.category && b.category.icon) || 'tag'}" class="w-3.5 h-3.5"></i>
            </div>
            <div>
              <div class="text-sm font-semibold text-slate-100">${this.esc(b.category ? b.category.name : "Categoria")}</div>
              <div class="text-xs text-slate-500">${b.month}</div>
            </div>
          </div>
          <button onclick="app.editBudget(${b.id})" class="p-1.5 text-slate-400 hover:text-indigo-400 transition">
            <i data-lucide="pencil" class="w-4 h-4"></i>
          </button>
        </div>
        <div class="w-full progress-track my-2">
          <div class="progress-fill h-2" style="width:${Math.min(100, pct)}%; background:${color}"></div>
        </div>
        <div class="flex justify-between items-end gap-2">
          <div class="text-right">
            <div class="text-xs font-bold tabular-nums text-slate-100" data-money-raw="${b.spent || 0}">${formatMoney(b.spent || 0)}</div>
            <div class="text-[10px] text-slate-500">usado de ${formatMoney(b.limit_amount)}</div>
          </div>
          <div class="text-right">
            <div class="text-xs font-bold ${pct >= (b.alert_pct || 80) ? "text-[#F59E0B]" : "text-slate-300"}" data-money-raw="${pct}">${pct.toFixed(0)}%</div>
            <div class="text-[10px] text-slate-500">sobra/dia: ${formatMoney(b.daily_surplus || 0)}</div>
          </div>
        </div>
        ${pct >= (b.alert_pct || 80) ? `<div class="mt-2 text-[10px] ${pct >= 100 ? "text-[#F43F5E]" : "text-[#F59E0B]"} font-semibold">⚠ ${pct >= 100 ? "Limite excedido" : "Próximo do limite"} (alerta ${b.alert_pct || 80}%)</div>` : ""}
      `;
      list.appendChild(el);
    });
    lucide.createIcons({ nodes: list.querySelectorAll("[data-lucide]") });
    this.renderMoney();
  }

  /* ------------------------------------------------------------------ Modal Orçamento */
  setupBudgetModal() {
    const form = document.getElementById("budgetForm");
    const monthSel = document.getElementById("budgetMonthSelect");
    monthSel.addEventListener("change", () => this.renderGoals());

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const payload = {
        category_id: Number(document.getElementById("budgetCategory").value),
        month: document.getElementById("budgetMonth").value || this.currentBudgetMonth(),
        limit_amount: parseFloat(document.getElementById("budgetLimit").value.replace(",", ".")),
        alert_pct: Number(document.getElementById("budgetAlert").value) || 80,
      };
      try {
        if (document.getElementById("budgetId").value) {
          await this._fetch(`/api/budgets/${document.getElementById("budgetId").value}`, {
            method: "PUT",
            body: JSON.stringify(payload),
          });
        } else {
          await this._fetch("/api/budgets", { method: "POST", body: JSON.stringify(payload) });
        }
        this.closeBudgetModal();
        await this.loadData();
        this.renderGoals();
      } catch (err) {
        alert("Erro ao salvar orçamento: " + err.message);
      }
    });
  }

  openBudgetModal(budget = null) {
    document.getElementById("budgetForm").reset();
    document.getElementById("budgetId").value = "";
    document.getElementById("budgetMonth").value = this.currentBudgetMonth();
    document.getElementById("budgetAlert").value = 80;
    document.getElementById("budgetModalTitle").textContent = budget ? "Editar orçamento" : "Novo orçamento";

    if (budget) {
      document.getElementById("budgetId").value = budget.id;
      document.getElementById("budgetCategory").value = budget.category_id;
      document.getElementById("budgetLimit").value = budget.limit_amount;
      document.getElementById("budgetAlert").value = budget.alert_pct;
      document.getElementById("budgetMonth").value = budget.month;
    }

    document.getElementById("budgetModalOverlay").classList.remove("hidden");
    document.getElementById("budgetModal").classList.remove("hidden");
  }

  closeBudgetModal() {
    document.getElementById("budgetModalOverlay").classList.add("hidden");
    document.getElementById("budgetModal").classList.add("hidden");
  }

  async editBudget(id) {
    const b = this.state.budgets.find((x) => x.id === id);
    if (b) this.openBudgetModal(b);
  }

  /* ------------------------------------------------------------------ Modal Fluxo de Caixa */
  setupCashflowModal() {
    // Botões de dias
    [30, 60, 90].forEach((d) => {
      document.getElementById(`cfBtn${d}`).addEventListener("click", () => {
        document.querySelectorAll('[id^="cfBtn"]').forEach((el) => {
          el.className = "px-3 py-2 rounded-xl text-xs font-medium border border-[#334155] text-slate-300 hover:bg-indigo-600/20 hover:text-indigo-400 transition";
        });
        document.getElementById(`cfBtn${d}`).className = "px-3 py-2 rounded-xl text-xs font-medium border border-indigo-500/50 bg-indigo-600/20 text-indigo-400 transition";
        this.loadCashflow(d);
      });
    });
  }

  async openCashflowModal() {
    document.getElementById("cashflowModalOverlay").classList.remove("hidden");
    document.getElementById("cashflowModal").classList.remove("hidden");
    this.loadCashflow(this.state.cashflowDays);
  }

  closeCashflowModal() {
    document.getElementById("cashflowModalOverlay").classList.add("hidden");
    document.getElementById("cashflowModal").classList.add("hidden");
  }

  async loadCashflow(days) {
    this.state.cashflowDays = days;
    try {
      const data = await this._fetch(`/dashboard/cash-flow-projection?days=${days}`);
      document.getElementById("cfCurrentBalance").dataset.moneyRaw = data.current_balance;
      document.getElementById("cfCurrentBalance").textContent = this.state.privacy ? "R$ ••••" : formatMoney(data.current_balance);
      document.getElementById("cfProjectedBalance").dataset.moneyRaw = data.projected_balance;
      document.getElementById("cfProjectedBalance").textContent = this.state.privacy ? "R$ ••••" : formatMoney(data.projected_balance);

      const banner = document.getElementById("cfCriticalBanner");
      if (data.critical_days && data.critical_days.length > 0) {
        banner.classList.remove("hidden");
      } else {
        banner.classList.add("hidden");
      }

      this.renderCashflowChart(data.daily);
      this.renderCashflowTable(data.daily);
      this.renderMoney();
    } catch (err) {
      console.error(err);
    }
  }

  renderCashflowChart(daily) {
    const ctx = document.getElementById("chartCashflow").getContext("2d");
    if (this.chartCashflow) this.chartCashflow.destroy();
    if (!daily || daily.length === 0) return;

    const labels = daily.map((d) => formatDateBrShort(d.date));
    this.chartCashflow = new Chart(ctx, {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            label: "Saldo projetado",
            data: daily.map((d) => d.projected_balance),
            borderColor: "#6366F1",
            backgroundColor: "rgba(99, 102, 241, 0.1)",
            fill: true,
            tension: 0.3,
            pointRadius: 0,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          y: { grid: { color: "#334155" }, ticks: { color: "#94A3B8", font: { size: 10 }, callback: (v) => formatMoney(v) } },
          x: { grid: { display: false }, ticks: { color: "#94A3B8", font: { size: 10 }, maxRotation: 0 } },
        },
        animation: { duration: 600 },
      },
    });
  }

  renderCashflowTable(daily) {
    const tbody = document.getElementById("cfTableBody");
    tbody.innerHTML = "";
    if (!daily || daily.length === 0) return;
    daily.forEach((d) => {
      const critical = d.critical;
      const row = document.createElement("tr");
      row.className = `group ${critical ? "bg-[#F43F5E]/10" : ""} transition`;
      row.innerHTML = `
        <td class="px-4 py-3 text-sm text-slate-300 tabular-nums">${formatDateBr(d.date)}</td>
        <td class="px-4 py-3 text-right text-sm text-emerald-400 tabular-nums" data-money-raw="${d.projected_income}">${formatMoney(d.projected_income)}</td>
        <td class="px-4 py-3 text-right text-sm text-coral-400 tabular-nums" data-money-raw="${d.projected_expense}">${formatMoney(d.projected_expense)}</td>
        <td class="px-4 py-3 text-right text-sm font-bold tabular-nums ${critical ? "text-[#F43F5E]" : "text-slate-100"}" data-money-raw="${d.projected_balance}">${formatMoney(d.projected_balance)}</td>
        <td class="px-4 py-3 text-right text-xs">
          <span class="px-2 py-0.5 rounded text-[10px] font-semibold ${critical ? "bg-[#F43F5E]/20 text-[#F43F5E]" : "bg-[#10B981]/20 text-[#10B981]"}>${critical ? "Crítico" : "OK"}</span>
        </td>
      `;
      tbody.appendChild(row);
    });
    this.renderMoney();
  }

  /* ------------------------------------------------------------------ Utilitários */
  esc(s) {
    const div = document.createElement("div");
    div.textContent = s;
    return div.innerHTML;
  }
}

/* ========================================================================= Helpers globais ========================================================================= */

function formatMoney(v) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(v || 0);
}

function formatDateBr(iso) {
  if (!iso) return "";
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

function formatDateBrShort(iso) {
  if (!iso) return "";
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}
