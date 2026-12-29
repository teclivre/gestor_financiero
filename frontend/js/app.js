/* =========================================================================
   NexoFinance — Aplicação SPA (vanilla JS)
   Fase 1 + Fase 2 + Fase 3:
   - Dashboard, Extrato, Cartões, Metas (Orçamento)
   - Modal de novo lançamento + parcelamento no cartão
   - Edição/exclusão de parcela isolada ou todas futuras
   - Faturas dos cartões, comprometimento futuro, fluxo de caixa
   - Orçamento por categoria com barras de progresso e alerta
   - Privacidade (olho) com localStorage
   - Chart.js: donut, comprometimento futuro, fluxo de caixa
   - Fase 3: Caixinhas de Provisão, Importação (CSV/OFX) + Regras + Duplicidade,
             Reembolsos compartilhados, Offline-first (IndexedDB + Service Worker)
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
      provisionCaixas: [],
      categorizationRules: [],
      reimbursements: [],
      importItems: [],       // itens da pré-visualização de importação
      importJobId: null,
      importSource: "csv",
      privacy: localStorage.getItem("nf_privacy") === "true",
      editingId: null,
      cashflowDays: 30,
      online: navigator.onLine,
      syncPending: 0,
      cardVisibility: {},  // card_id -> boolean (true = visível, false = mascarado)
    };
    this.chart = null;
    this.chartFuture = null;
    this.chartCashflow = null;
    this.txType = "expense";
    this.cashflowInterval = null;
    this.dbName = "NexoFinanceOffline";
    this.dbVersion = 1;
    this.idb = null;
  }

  /* ------------------------------------------------------------------ Init */
  async init() {
    lucide.createIcons();
    await this.initIDB();
    await this.loadData();
    this.setupPrivacy();
    this.setupFilters();
    this.setupModal();
    this.setupBudgetModal();
    this.setupCashflowModal();
    this.setupProvisionModal();
    this.setupImportModal();
    this.setupRuleModal();
    this.setupCardModal();
    this.setupCardCreateModal();
    this.setView("dashboard");

    const today = new Date().toISOString().split("T")[0];
    document.getElementById("txDate").value = today;
    document.getElementById("txInstallmentFirstDate").value = today;

    document.getElementById("txAccount").addEventListener("change", (e) => {
      this.toggleInstallmentBox(e.target.value);
    });
    document.getElementById("btnTxExpense").addEventListener("click", () => {
      setTimeout(() => this.toggleInstallmentBox(document.getElementById("txAccount").value), 0);
    });

    // Reembolsável checkbox mostra/esconde campos
    document.getElementById("txReimbursable").addEventListener("change", (e) => {
      document.getElementById("reimbursableBox").classList.toggle("hidden", !e.target.checked);
    });

    // Offline / Online listeners
    window.addEventListener("online", () => {
      this.state.online = true;
      this.updateSyncIndicator();
      this.syncOfflineQueue();
    });
    window.addEventListener("offline", () => {
      this.state.online = false;
      this.updateSyncIndicator();
    });

    // Processar fila offline pendente ao iniciar
    this.processOfflineQueue();
  }

  /* ------------------------------------------------------------------ IndexedDB (offline queue) */
  async initIDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(this.dbName, this.dbVersion);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains("offlineTx")) {
          const store = db.createObjectStore("offlineTx", { keyPath: "id", autoIncrement: true });
          store.createIndex("createdAt", "createdAt", { unique: false });
        }
      };
      req.onsuccess = (e) => {
        this.idb = e.target.result;
        resolve();
      };
      req.onerror = () => reject(req.error);
    });
  }

  async getOfflineQueue() {
    if (!this.idb) return [];
    return new Promise((resolve) => {
      const tx = this.idb.transaction("offlineTx", "readonly");
      const store = tx.objectStore("offlineTx");
      const all = [];
      store.openCursor().onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          all.push(cursor.value);
          cursor.continue();
        } else {
          resolve(all);
        }
      };
    });
  }

  async addOfflineTx(payload) {
    if (!this.idb) return;
    const tx = this.idb.transaction("offlineTx", "readwrite");
    const store = tx.objectStore("offlineTx");
    store.add({ ...payload, createdAt: new Date().toISOString(), synced: false });
    return new Promise((resolve) => (tx.oncomplete = resolve));
  }

  async removeOfflineTx(id) {
    if (!this.idb) return;
    const tx = this.idb.transaction("offlineTx", "readwrite");
    tx.objectStore("offlineTx").delete(id);
    return new Promise((resolve) => (tx.oncomplete = resolve));
  }

  async processOfflineQueue() {
    const queue = await this.getOfflineQueue();
    this.state.syncPending = queue.length;
    this.updateSyncIndicator();

    if (!this.state.online || queue.length === 0) return;

    for (const item of queue) {
      try {
        await this._fetch("/transactions", {
          method: "POST",
          body: JSON.stringify(item.payload),
        });
        await this.removeOfflineTx(item.id);
      } catch (err) {
        console.error("Falha ao sincronizar offline:", err);
        break;
      }
    }
    this.state.syncPending = await (() => new Promise((res) => {
      const t = this.idb.transaction("offlineTx", "readonly");
      const s = t.objectStore("offlineTx");
      const all = [];
      s.openCursor().onsuccess = (e) => {
        const c = e.target.result;
        if (c) { all.push(c.value); c.continue(); } else res(all.length);
      };
    })) || 0;
    this.updateSyncIndicator();
    await this.loadData();
    this.setView(this.state.view);
  }

  async syncOfflineQueue() {
    await this.processOfflineQueue();
  }

  updateSyncIndicator() {
    const el = document.getElementById("syncIndicator");
    const txt = document.getElementById("syncText");
    if (!el) return;
    if (this.state.syncPending > 0 || !this.state.online) {
      el.classList.remove("hidden");
      txt.textContent = !this.state.online
        ? "Offline — lançamentos em fila"
        : `${this.state.syncPending} lançamento(s) pendente(s) de sincronização`;
    } else {
      el.classList.add("hidden");
    }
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
    this.populateProvisionSelects();
    this.populateRuleSelects();
  }

  async loadDashboardExtra() {
    const [bills, future, budgets, provisions, reimbursements] = await Promise.all([
      this._fetch("/dashboard/card-bills"),
      this._fetch("/dashboard/future-commitment?months=6"),
      this._fetch("/budgets?month=" + this.currentBudgetMonth()),
      this._fetch("/provision-caixas?status=active"),
      this._fetch("/reimbursement/summary"),
    ]);
    this.state.bills = bills;
    this.state.futureCommitment = future;
    this.state.budgets = budgets;
    this.state.provisionCaixas = provisions;
    this.state.reimbursements = reimbursements;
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
    else if (view === "reimbursements") this.renderReimbursements();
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
      const cardId = el.dataset.cardId;
      const cardMasked = cardId && !this.state.cardVisibility[cardId];
      if (this.state.privacy || cardMasked) {
        el.textContent = "R$ ••••";
      } else {
        el.textContent = formatMoney(raw);
      }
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

  populateProvisionSelects() {
    const sel = document.getElementById("provisionAccount");
    sel.innerHTML = '<option value="">Nenhuma (apenas reserva)</option>';
    this.state.accounts.forEach((a) => {
      const o = document.createElement("option");
      o.value = a.id;
      o.textContent = a.name;
      sel.appendChild(o);
    });
  }

  populateRuleSelects() {
    const sel = document.getElementById("ruleCategory");
    sel.innerHTML = "";
    const expenseCats = this.state.categories.filter((c) => c.type === "expense");
    expenseCats.forEach((c) => {
      const o = document.createElement("option");
      o.value = c.id;
      o.textContent = c.name;
      sel.appendChild(o);
    });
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
      const isReimbursable = document.getElementById("txReimbursable").checked;

      const payload = {
        type: this.txType,
        amount: parseFloat(amountRaw),
        date: document.getElementById("txDate").value,
        description: document.getElementById("txDescription").value.trim(),
        category_id: Number(document.getElementById("txCategory").value) || null,
        status: document.getElementById("txStatus").value,
        is_reimbursable: isReimbursable ? 1 : 0,
        reimbursement_person: document.getElementById("txReimbursementPerson").value.trim() || null,
        reimbursement_status: document.getElementById("txReimbursementStatus").value,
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
        if (!this.state.online) {
          // Salvar offline
          await this.addOfflineTx(payload);
          this.state.syncPending += 1;
          this.updateSyncIndicator();
          alert("Sem conexão. Lançamento salvo localmente e será sincronizado ao voltar online.");
          this.closeModal();
          await this.loadData();
          this.setView(this.state.view);
          return;
        }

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
    document.getElementById("txReimbursable").checked = false;
    document.getElementById("installmentBox").classList.add("hidden");
    document.getElementById("reimbursableBox").classList.add("hidden");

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
      document.getElementById("txReimbursable").checked = tx.is_reimbursable === 1 || tx.is_reimbursable === true;
      document.getElementById("txReimbursementPerson").value = tx.reimbursement_person || "";
      document.getElementById("txReimbursementStatus").value = tx.reimbursement_status || "pending";
      if (tx.is_reimbursable) document.getElementById("reimbursableBox").classList.remove("hidden");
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
      this.renderProvisionSummary();
      this.renderReimbursementSummary();
      this.renderMoney();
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
        datasets: [{
          label: "Comprometimento",
          data: data.map((d) => d.total),
          backgroundColor: "#6366F1",
          borderRadius: 4,
        }],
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
      data: { labels, datasets: [{ data, backgroundColor: colors, borderWidth: 0, hoverOffset: 24, spacing: 2 }] },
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
    legend.innerHTML = items.map(
      (i) => `
        <div class="flex items-center gap-2">
          <span class="w-3 h-3 rounded-full" style="background:${i.color}"></span>
          <span class="text-xs text-slate-300">${this.esc(i.category)}</span>
          <span class="text-xs font-bold text-slate-100 ml-auto tabular-nums" data-money-raw="${i.total}">${formatMoney(i.total)}</span>
        </div>
      `
    ).join("");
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
      const isReimb = t.is_reimbursable ? ` <span class="text-[10px] text-amber-400 ml-1">🔄 ${t.reimbursement_person || ""}</span>` : "";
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
          <div class="text-sm font-medium text-slate-100 truncate">${this.esc(t.description)}${isInstallment}${isReimb}</div>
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

  /* =========================================================================
     FASE 3: Caixinhas de Provisão
     ========================================================================= */
  renderProvisionSummary() {
    const list = document.getElementById("provisionList");
    const empty = document.getElementById("provisionEmpty");
    list.innerHTML = "";
    const caixas = this.state.provisionCaixas || [];
    if (caixas.length === 0) {
      list.classList.add("hidden");
      empty.classList.remove("hidden");
      return;
    }
    list.classList.remove("hidden");
    empty.classList.add("hidden");
    caixas.forEach((c) => {
      const pct = c.target_amount > 0 ? Math.min(100, (Number(c.reserved_amount) / Number(c.target_amount)) * 100) : 0;
      const remaining = Number(c.target_amount) - Number(c.reserved_amount);
      const color = pct >= 100 ? "#10B981" : pct >= 50 ? "#F59E0B" : "#6366F1";
      const el = document.createElement("div");
      el.className = "flex items-center justify-between p-3 rounded-xl bg-[#0B1120]/40 border border-[#334155]/40";
      el.innerHTML = `
        <div class="flex-1 min-w-0">
          <div class="text-xs font-medium text-slate-100 truncate">${this.esc(c.name)}</div>
          <div class="text-[10px] text-slate-500">Vencimento: ${formatDateBr(c.due_date)} • ${c.status}</div>
        </div>
        <div class="w-32">
          <div class="w-full h-1 bg-[#334155] rounded-full overflow-hidden mb-1">
            <div class="h-full" style="width:${pct}%; background:${color}"></div>
          </div>
          <div class="text-[10px] text-slate-400 flex justify-between">
            <span>${formatMoney(c.reserved_amount)}</span>
            <span>${formatMoney(c.target_amount)}</span>
          </div>
        </div>
        <div class="flex gap-1">
          <button onclick="app.aportarProvision(${c.id})" class="p-1.5 text-amber-400 hover:bg-amber-500/10 rounded-lg transition" title="Aportar">
            <i data-lucide="plus-circle" class="w-4 h-4"></i>
          </button>
          ${c.status === "active"
            ? `<button onclick="app.liquidarProvision(${c.id})" class="p-1.5 text-emerald-400 hover:bg-emerald-500/10 rounded-lg transition" title="Liquidar">
                <i data-lucide="check-circle-2" class="w-4 h-4"></i>
              </button>`
            : `<span class="p-1.5 text-slate-500 rounded-lg"><i data-lucide="check" class="w-4 h-4 opacity-50"></i></span>`
          }
        </div>
      `;
      list.appendChild(el);
    });
    lucide.createIcons({ nodes: list.querySelectorAll("[data-lucide]") });
  }

  renderProvisionListGoals() {
    const list = document.getElementById("provisionListGoals");
    const empty = document.getElementById("provisionEmptyGoals");
    list.innerHTML = "";
    const caixas = this.state.provisionCaixas || [];
    if (caixas.length === 0) {
      list.classList.add("hidden");
      empty.classList.remove("hidden");
      return;
    }
    list.classList.remove("hidden");
    empty.classList.add("hidden");
    caixas.forEach((c) => {
      const pct = c.target_amount > 0 ? Math.min(100, (Number(c.reserved_amount) / Number(c.target_amount)) * 100) : 0;
      const remaining = Number(c.target_amount) - Number(c.reserved_amount);
      const color = pct >= 100 ? "#10B981" : pct >= 50 ? "#F59E0B" : "#6366F1";
      const el = document.createElement("div");
      el.className = "banking-card p-4 rounded-2xl border border-[#334155]";
      el.innerHTML = `
        <div class="flex items-center justify-between mb-3">
          <div class="flex items-center gap-2">
            <div class="w-7 h-7 rounded-xl flex items-center justify-center" style="background:${color}20; color:${color}">
              <i data-lucide="piggy-bank" class="w-3.5 h-3.5"></i>
            </div>
            <div>
              <div class="text-sm font-semibold text-slate-100">${this.esc(c.name)}</div>
              <div class="text-xs text-slate-500">Vence ${formatDateBr(c.due_date)} • ${c.status}</div>
            </div>
          </div>
          <button onclick="app.editProvision(${c.id})" class="p-1.5 text-slate-400 hover:text-indigo-400 transition">
            <i data-lucide="pencil" class="w-4 h-4"></i>
          </button>
        </div>
        <div class="w-full h-1.5 bg-[#334155] rounded-full overflow-hidden mb-3">
          <div class="h-full" style="width:${pct}%; background:${color}"></div>
        </div>
        <div class="grid grid-cols-3 gap-4 text-xs">
          <div>
            <div class="text-slate-500">Reservado</div>
            <div class="text-slate-100 tabular-nums" data-money-raw="${c.reserved_amount}">${formatMoney(c.reserved_amount)}</div>
          </div>
          <div>
            <div class="text-slate-500">Alvo</div>
            <div class="text-slate-100 tabular-nums" data-money-raw="${c.target_amount}">${formatMoney(c.target_amount)}</div>
          </div>
          <div>
            <div class="text-slate-500">Falta</div>
            <div class="text-amber-400 tabular-nums" data-money-raw="${remaining}">${formatMoney(remaining)}</div>
          </div>
        </div>
        <div class="flex gap-2 mt-3">
          <button onclick="app.aportarProvision(${c.id})" class="flex-1 py-2 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 text-xs font-semibold border border-amber-500/20 transition">
            Aportar
          </button>
          ${c.status === "active"
            ? `<button onclick="app.liquidarProvision(${c.id})" class="flex-1 py-2 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 text-xs font-semibold border border-emerald-500/20 transition">
                Liquidar
              </button>`
            : ""
          }
        </div>
      `;
      list.appendChild(el);
    });
    this.renderMoney();
    lucide.createIcons({ nodes: list.querySelectorAll("[data-lucide]") });
  }

  setupProvisionModal() {
    const form = document.getElementById("provisionForm");
    const today = new Date().toISOString().split("T")[0];
    document.getElementById("provisionDueDate").value = today;

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const payload = {
        name: document.getElementById("provisionName").value.trim(),
        target_amount: parseFloat(document.getElementById("provisionTarget").value.replace(",", ".")),
        reserved_amount: parseFloat(document.getElementById("provisionReserved").value.replace(",", ".")) || 0,
        due_date: document.getElementById("provisionDueDate").value,
        account_id: Number(document.getElementById("provisionAccount").value) || null,
        status: "active",
      };
      try {
        if (document.getElementById("provisionId").value) {
          await this._fetch(`/api/provision-caixas/${document.getElementById("provisionId").value}`, {
            method: "PUT",
            body: JSON.stringify(payload),
          });
        } else {
          await this._fetch("/api/provision-caixas", { method: "POST", body: JSON.stringify(payload) });
        }
        this.closeProvisionModal();
        await this.loadDashboardExtra();
        this.setView(this.state.view);
      } catch (err) {
        alert("Erro ao salvar caixinha: " + err.message);
      }
    });

    // Recalcular sugestão mensal ao alterar valores
    const recalc = () => {
      const target = parseFloat(document.getElementById("provisionTarget").value.replace(",", ".")) || 0;
      const reserved = parseFloat(document.getElementById("provisionReserved").value.replace(",", ".")) || 0;
      const due = document.getElementById("provisionDueDate").value;
      const el = document.getElementById("provisionMonthlySuggested");
      if (!target || !due) { el.textContent = "R$ 0,00"; el.dataset.moneyRaw = 0; this.renderMoney(); return; }
      const today = new Date();
      const dueDate = new Date(due);
      let monthsLeft = (dueDate.getFullYear() - today.getFullYear()) * 12 + (dueDate.getMonth() - today.getMonth());
      if (dueDate.getDate() < today.getDate()) monthsLeft -= 1;
      monthsLeft = Math.max(monthsLeft, 1);
      const monthly = ((target - reserved) / monthsLeft).toFixed(2);
      el.dataset.moneyRaw = monthly;
      el.textContent = formatMoney(parseFloat(monthly));
      this.renderMoney();
    };
    ["provisionTarget", "provisionReserved", "provisionDueDate"].forEach((id) => {
      document.getElementById(id).addEventListener("input", recalc);
    });
    recalc();
  }

  openProvisionModal(caixa = null) {
    document.getElementById("provisionForm").reset();
    document.getElementById("provisionId").value = "";
    document.getElementById("provisionModalTitle").textContent = caixa ? "Editar caixinha" : "Nova caixinha de provisão";

    if (caixa) {
      document.getElementById("provisionId").value = caixa.id;
      document.getElementById("provisionName").value = caixa.name;
      document.getElementById("provisionTarget").value = caixa.target_amount;
      document.getElementById("provisionReserved").value = caixa.reserved_amount;
      document.getElementById("provisionDueDate").value = caixa.due_date;
      document.getElementById("provisionAccount").value = caixa.account_id || "";
    }

    document.getElementById("provisionModalOverlay").classList.remove("hidden");
    document.getElementById("provisionModal").classList.remove("hidden");
  }

  closeProvisionModal() {
    document.getElementById("provisionModalOverlay").classList.add("hidden");
    document.getElementById("provisionModal").classList.add("hidden");
  }

  async editProvision(id) {
    const c = this.state.provisionCaixas.find((x) => x.id === id);
    if (c) this.openProvisionModal(c);
  }

  async aportarProvision(id) {
    const c = this.state.provisionCaixas.find((x) => x.id === id);
    if (!c) return;
    const amount = prompt("Valor do aporte (R$):", c.monthly_suggested || "0");
    if (amount === null) return;
    const amt = parseFloat(amount.replace(",", "."));
    if (!amt) return;
    try {
      await this._fetch(`/api/provision-caixas/${id}/aportar`, {
        method: "POST",
        body: JSON.stringify({ amount: amt }),
      });
      await this.loadDashboardExtra();
      this.setView(this.state.view);
    } catch (err) {
      alert("Erro ao aportar: " + err.message);
    }
  }

  async liquidarProvision(id) {
    if (!confirm("Deseja marcar esta caixinha como liquidada?")) return;
    try {
      await this._fetch(`/api/provision-caixas/${id}/liquidar`, { method: "POST" });
      await this.loadDashboardExtra();
      this.setView(this.state.view);
    } catch (err) {
      alert("Erro ao liquidar: " + err.message);
    }
  }

  /* =========================================================================
     FASE 3: Reembolsos
     ========================================================================= */
  renderReimbursementSummary() {
    const list = document.getElementById("reimbursementSummary");
    const empty = document.getElementById("reimbursementEmpty");
    list.innerHTML = "";
    const summary = this.state.reimbursements || {};
    if (!summary.by_person || summary.by_person.length === 0) {
      list.classList.add("hidden");
      empty.classList.remove("hidden");
      return;
    }
    list.classList.remove("hidden");
    empty.classList.add("hidden");
    summary.by_person.forEach((p) => {
      const el = document.createElement("div");
      el.className = "flex items-center justify-between p-2 rounded-xl bg-[#0B1120]/30 border border-[#334155]/30";
      el.innerHTML = `
        <div class="flex-1 min-w-0">
          <div class="text-xs font-medium text-slate-100">${this.esc(p.person)}</div>
          <div class="text-[10px] text-slate-500">R$ ${formatMoney(p.total)} total • R$ ${formatMoney(p.received)} recebido</div>
        </div>
        <div class="text-right">
          <div class="text-xs font-bold text-amber-400 tabular-nums" data-money-raw="${p.pending}">${formatMoney(p.pending)}</div>
          <div class="text-[10px] text-slate-500">pendente</div>
        </div>
      `;
      list.appendChild(el);
    });
    this.renderMoney();
  }

  renderReimbursementListGoals() {
    const list = document.getElementById("reimbursementListGoals");
    const empty = document.getElementById("reimbursementEmptyGoals");
    list.innerHTML = "";
    const summary = this.state.reimbursements || {};
    if (!summary.by_person || summary.by_person.length === 0) {
      list.classList.add("hidden");
      empty.classList.remove("hidden");
      return;
    }
    list.classList.remove("hidden");
    empty.classList.add("hidden");
    summary.by_person.forEach((p) => {
      const el = document.createElement("div");
      el.className = "banking-card p-4 rounded-2xl border border-[#334155]";
      el.innerHTML = `
        <div class="flex items-center justify-between mb-2">
          <div class="text-sm font-semibold text-slate-100">${this.esc(p.person)}</div>
          <div class="text-xs font-bold text-amber-400 tabular-nums" data-money-raw="${p.pending}">${formatMoney(p.pending)}</div>
        </div>
        <div class="text-xs text-slate-500">Total: ${formatMoney(p.total)} • Recebido: ${formatMoney(p.received)} • Pendente: ${formatMoney(p.pending)}</div>
        <div class="mt-3">
          <button onclick="app.markPersonReceived('${this.escJs(p.person)}')" class="px-3 py-1 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 text-xs font-semibold border border-emerald-500/20 transition">
            Marcar tudo como recebido
          </button>
        </div>
      `;
      list.appendChild(el);
    });
    this.renderMoney();
  }

  async renderReimbursements() {
    try {
      const [summary, txs] = await Promise.all([
        this._fetch("/reimbursement/summary"),
        this._fetch("/reimbursement/transactions"),
      ]);
      this.state.reimbursements = summary;
      this.state.reimbursableTransactions = txs;

      document.getElementById("reimbTotalPending").dataset.moneyRaw = summary.total_pending;
      document.getElementById("reimbTotalPending").textContent = formatMoney(summary.total_pending);
      document.getElementById("reimbTotalReceived").dataset.moneyRaw = summary.total_received;
      document.getElementById("reimbTotalReceived").textContent = formatMoney(summary.total_received);
      document.getElementById("reimbTotalPeople").textContent = summary.by_person ? summary.by_person.length : 0;

      const tbody = document.getElementById("reimbursementTableBody");
      tbody.innerHTML = "";
      if (!txs || txs.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="p-4 text-center text-slate-500 text-sm">Sem lançamentos reembolsáveis.</td></tr>`;
        return;
      }
      txs.forEach((t) => {
        const statusColor = t.reimbursement_status === "received" ? "#10B981" : "#F59E0B";
        const statusLabel = t.reimbursement_status === "received" ? "Recebido" : "Pendente";
        const row = document.createElement("tr");
        row.className = "group hover:bg-[#334155]/30 transition";
        row.innerHTML = `
          <td class="px-5 py-4">
            <div class="text-sm font-medium text-slate-100 truncate">${this.esc(t.description)}</div>
            <div class="text-xs text-slate-500">${formatDateBr(t.date)}</div>
          </td>
          <td class="px-5 py-4 text-right">
            <span class="text-xs font-medium text-slate-300">${this.esc(t.reimbursement_person || "—")}</span>
          </td>
          <td class="px-5 py-4 text-right">
            <div class="text-sm font-bold tabular-nums text-coral-400" data-money-raw="${Math.abs(t.amount)}">${formatMoney(Math.abs(t.amount))}</div>
          </td>
          <td class="px-5 py-4 text-right">
            <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
              t.reimbursement_status === "received"
                ? "bg-[#10B981]/10 text-[#10B981] border-[#10B981]/20"
                : "bg-[#F59E0B]/10 text-[#F59E0B] border-[#F59E0B]/20"
            }">${statusLabel}</span>
          </td>
          <td class="px-5 py-4 text-right">
            <button onclick="app.toggleReimbursementReceived(${t.id}, '${t.reimbursement_status}')" class="p-2 text-slate-400 hover:text-${t.reimbursement_status === "received" ? "slate-400" : "emerald-400"} transition" title="${t.reimbursement_status === "received" ? "Desmarcar recebido" : "Marcar como recebido"}">
              <i data-lucide="${t.reimbursement_status === "received" ? "clock" : "check-circle-2"}" class="w-4 h-4"></i>
            </button>
          </td>
        `;
        tbody.appendChild(row);
      });
      lucide.createIcons({ nodes: tbody.querySelectorAll("[data-lucide]") });
      this.renderMoney();
    } catch (err) {
      console.error(err);
    }
  }

  async toggleReimbursementReceived(id, currentStatus) {
    try {
      await this._fetch(`/api/reimbursement/${id}/received`, {
        method: "PATCH",
        body: JSON.stringify({ transaction_id: id, received_at: new Date().toISOString().split("T")[0] }),
      });
      await this.renderReimbursements();
      await this.loadDashboardExtra();
      this.setView(this.state.view);
    } catch (err) {
      alert("Erro ao atualizar reembolso: " + err.message);
    }
  }

  async markPersonReceived(person) {
    if (!confirm(`Marcar todos os reembolsos de "${person}" como recebidos?`)) return;
    const txs = (this.state.reimbursableTransactions || []).filter((t) => t.reimbursement_person === person && t.reimbursement_status !== "received");
    for (const t of txs) {
      try {
        await this._fetch(`/api/reimbursement/${t.id}/received`, {
          method: "PATCH",
          body: JSON.stringify({ transaction_id: t.id, received_at: new Date().toISOString().split("T")[0] }),
        });
      } catch (err) {
        console.error(err);
      }
    }
    await this.renderReimbursements();
    await this.loadDashboardExtra();
    this.setView(this.state.view);
  }

  /* =========================================================================
     FASE 3: Importação de Extrato (CSV / OFX)
     ========================================================================= */
  setImportSource(source) {
    this.state.importSource = source;
    document.getElementById("importSourceCsv").className = source === "csv"
      ? "flex-1 py-2 rounded-xl border border-indigo-500/50 bg-indigo-600/20 text-indigo-400 transition"
      : "flex-1 py-2 rounded-xl border border-[#334155] text-xs font-medium text-slate-300 hover:bg-[#334155] transition";
    document.getElementById("importSourceOfx").className = source === "ofx"
      ? "flex-1 py-2 rounded-xl border border-indigo-500/50 bg-indigo-600/20 text-indigo-400 transition"
      : "flex-1 py-2 rounded-xl border border-[#334155] text-xs font-medium text-slate-300 hover:bg-[#334155] transition";
  }

  async openImportModal() {
    document.getElementById("importFile").value = "";
    document.getElementById("importFileName").textContent = "";
    document.getElementById("importPreview").classList.add("hidden");
    document.getElementById("importPreviewBody").innerHTML = "";
    this.state.importItems = [];
    this.state.importJobId = null;
    this.setImportSource("csv");

    document.getElementById("importModalOverlay").classList.remove("hidden");
    document.getElementById("importModal").classList.remove("hidden");
  }

  closeImportModal() {
    document.getElementById("importModalOverlay").classList.add("hidden");
    document.getElementById("importModal").classList.add("hidden");
  }

  closeRuleModal() {
    document.getElementById("ruleModalOverlay").classList.add("hidden");
    document.getElementById("ruleModal").classList.add("hidden");
  }

  async handleImportFile() {
    const file = document.getElementById("importFile").files[0];
    if (!file) return;
    document.getElementById("importFileName").textContent = file.name;

    const formData = new FormData();
    formData.append("file", file);

    try {
      const res = await fetch(`${this.API}/import/preview?source=${this.state.importSource}`, {
        method: "POST",
        body: formData,
      });
      if (!res.ok) throw new Error("Erro na pré-visualização");
      const data = await res.json();
      this.state.importJobId = data.job_id;
      this.state.importItems = data.items;
      this.renderImportPreview(data);
    } catch (err) {
      alert("Erro ao importar: " + err.message);
    }
  }

  renderImportPreview(data) {
    const preview = document.getElementById("importPreview");
    const body = document.getElementById("importPreviewBody");
    const stats = document.getElementById("importStats");
    preview.classList.remove("hidden");
    body.innerHTML = "";
    stats.textContent = `${data.total_items} itens • ${data.duplicates} duplicatas`;

    data.items.forEach((item) => {
      const row = document.createElement("tr");
      row.className = `group ${item.is_duplicate ? "bg-[#F59E0B]/10" : ""}`;
      const selected = item.selected !== false;
      const catName = item.category_name || (item.suggested_category_id !== null ? this.state.categories.find(c => c.id === item.suggested_category_id)?.name || "—" : "—");
      row.innerHTML = `
        <td class="px-3 py-2"><input type="checkbox" class="rounded text-indigo-600 importItemCheckbox" data-idx="${item.id}" ${selected ? "checked" : ""} ${item.is_duplicate ? "disabled" : ""} /></td>
        <td class="px-3 py-2 text-slate-300 tabular-nums">${formatDateBr(item.date)}</td>
        <td class="px-3 py-2 text-slate-100 truncate max-w-xs ${item.is_duplicate ? "text-amber-400" : ""}">${this.esc(item.description)} ${item.is_duplicate ? '<span class="text-[10px] text-amber-400 ml-1" title="Possível duplicata">⚠️</span>' : ""}</td>
        <td class="px-3 py-2 text-right tabular-nums">${item.type === "income" ? "+" : "-"}${formatMoney(item.amount)}</td>
        <td class="px-3 py-2 text-right text-xs">${item.type === "income" ? '<span class="text-emerald-400">Receita</span>' : '<span class="text-coral-400">Despesa</span>'}</td>
        <td class="px-3 py-2 text-slate-400 text-xs">${catName}</td>
        <td class="px-3 py-2 text-right">
          <button onclick="app.suggestCategoryForItem(${item.id})" class="p-1 text-slate-400 hover:text-indigo-400 transition" title="Sugerir categoria">
            <i data-lucide="bot" class="w-3 h-3"></i>
          </button>
        </td>
      `;
      body.appendChild(row);
    });

    document.getElementById("importSelectAll").addEventListener("change", (e) => {
      document.querySelectorAll(".importItemCheckbox:not(:disabled)").forEach((cb) => {
        cb.checked = e.target.checked;
      });
    });

    lucide.createIcons({ nodes: body.querySelectorAll("[data-lucide]") });
  }

  async suggestCategoryForItem(idx) {
    const item = this.state.importItems.find((i) => i.id === idx);
    if (!item) return;
    try {
      const res = await this._fetch(`/api/categorization-rules/suggest?description=${encodeURIComponent(item.description)}`);
      if (res.category_id) {
        // Atualizar select da linha (simplificado: apenas marcar para aplicar no commit)
        item.suggested_category_id = res.category_id;
        item.category_name = res.category_name;
        alert(`Categoria sugerida: ${res.category_name}`);
        this.renderImportPreview({ items: this.state.importItems, total_items: this.state.importItems.length, duplicates: 0, job_id: this.state.importJobId });
      } else {
        alert("Nenhuma regra encontrada para esta descrição.");
      }
    } catch (err) {
      alert("Erro ao sugerir categoria: " + err.message);
    }
  }

  async commitImport() {
    const checkboxes = document.querySelectorAll(".importItemCheckbox:checked");
    if (checkboxes.length === 0) {
      alert("Selecione ao menos um item para importar.");
      return;
    }
    const ids = Array.from(checkboxes).map((cb) => Number(cb.dataset.idx));
    try {
      await this._fetch("/api/import/commit", {
        method: "POST",
        body: JSON.stringify({ job_id: this.state.importJobId, item_ids: ids }),
      });
      this.closeImportModal();
      await this.loadData();
      this.setView(this.state.view);
      alert("Importação concluída com sucesso.");
    } catch (err) {
      alert("Erro ao confirmar importação: " + err.message);
    }
  }

  /* =========================================================================
     FASE 3: Regras de Categorização
     ========================================================================= */
  async renderRules() {
    try {
      const rules = await this._fetch("/categorization-rules?active_only=true");
      this.state.categorizationRules = rules;
      const list = document.getElementById("rulesList");
      const empty = document.getElementById("rulesEmpty");
      list.innerHTML = "";
      if (!rules || rules.length === 0) {
        list.classList.add("hidden");
        empty.classList.remove("hidden");
        return;
      }
      list.classList.remove("hidden");
      empty.classList.add("hidden");
      rules.forEach((r) => {
        const el = document.createElement("div");
        el.className = "flex items-center justify-between p-2 rounded-xl bg-[#0B1120]/30 border border-[#334155]/30";
        el.innerHTML = `
          <div class="flex-1 min-w-0">
            <div class="text-xs font-medium text-slate-100 truncate">${this.esc(r.keyword)}</div>
            <div class="text-[10px] text-slate-500">→ ${this.esc(r.category ? r.category.name : "Categoria")}</div>
          </div>
          <div class="flex gap-1">
            <button onclick="app.editRule(${r.id})" class="p-1.5 text-slate-400 hover:text-indigo-400 transition">
              <i data-lucide="pencil" class="w-3 h-3"></i>
            </button>
            <button onclick="app.deleteRule(${r.id})" class="p-1.5 text-slate-400 hover:text-coral-400 transition">
              <i data-lucide="trash-2" class="w-3 h-3"></i>
            </button>
          </div>
        `;
        list.appendChild(el);
      });
      lucide.createIcons({ nodes: list.querySelectorAll("[data-lucide]") });
    } catch (err) {
      console.error(err);
    }
  }

  openRuleModal(rule = null) {
    document.getElementById("ruleForm").reset();
    document.getElementById("ruleId").value = "";
    document.getElementById("ruleModalTitle").textContent = rule ? "Editar regra" : "Nova regra de categorização";
    if (rule) {
      document.getElementById("ruleId").value = rule.id;
      document.getElementById("ruleKeyword").value = rule.keyword;
      document.getElementById("ruleCategory").value = rule.category_id;
      document.getElementById("ruleActive").checked = rule.is_active;
    }
    document.getElementById("ruleModalOverlay").classList.remove("hidden");
    document.getElementById("ruleModal").classList.remove("hidden");
  }

  async saveRule(e) {
    e.preventDefault();
    const payload = {
      keyword: document.getElementById("ruleKeyword").value.trim(),
      category_id: Number(document.getElementById("ruleCategory").value),
      is_active: document.getElementById("ruleActive").checked,
    };
    try {
      if (document.getElementById("ruleId").value) {
        await this._fetch(`/api/categorization-rules/${document.getElementById("ruleId").value}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
      } else {
        await this._fetch("/api/categorization-rules", { method: "POST", body: JSON.stringify(payload) });
      }
      this.closeRuleModal();
      await this.renderRules();
    } catch (err) {
      alert("Erro ao salvar regra: " + err.message);
    }
  }

  async editRule(id) {
    const r = this.state.categorizationRules.find((x) => x.id === id);
    if (r) this.openRuleModal(r);
  }

  async deleteRule(id) {
    if (!confirm("Deseja excluir esta regra?")) return;
    try {
      await this._fetch(`/api/categorization-rules/${id}`, { method: "DELETE" });
      await this.renderRules();
    } catch (err) {
      alert("Erro ao excluir regra: " + err.message);
    }
  }

  /* =========================================================================
     Cartão de crédito: edição e toggle de visibilidade (correção bug)
     ========================================================================= */
  setupCardModal() {
    const form = document.getElementById("cardForm");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const payload = {};
      const name = document.getElementById("cardName").value.trim();
      const lastFour = document.getElementById("cardLastFour").value.trim();
      const limit = document.getElementById("cardLimit").value.replace(",", ".");
      const closingDay = document.getElementById("cardClosingDay").value;
      const dueDay = document.getElementById("cardDueDay").value;
      const color = document.getElementById("cardColor").value;

      if (name) payload.name = name;
      if (lastFour) payload.last_four = lastFour;
      if (limit) payload.limit = parseFloat(limit);
      if (closingDay) payload.closing_day = parseInt(closingDay, 10);
      if (dueDay) payload.due_day = parseInt(dueDay, 10);
      if (color) payload.color = color;

      const cardId = document.getElementById("cardId").value;
      try {
        await this._fetch(`/api/credit-cards/${cardId}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        this.closeCardModal();
        await this.loadData();
        this.setView(this.state.view);
      } catch (err) {
        alert("Erro ao salvar cartão: " + err.message);
      }
    });
  }

  openCardModal(card) {
    document.getElementById("cardForm").reset();
    document.getElementById("cardId").value = card.id;
    document.getElementById("cardName").value = card.name || "";
    document.getElementById("cardLastFour").value = card.last_four || "";
    document.getElementById("cardLimit").value = card.limit || "";
    document.getElementById("cardClosingDay").value = card.closing_day || 10;
    document.getElementById("cardDueDay").value = card.due_day || 20;
    document.getElementById("cardColor").value = card.color || "#6366F1";
    document.getElementById("cardModalTitle").textContent = "Editar cartão";

    document.getElementById("cardModalOverlay").classList.remove("hidden");
    document.getElementById("cardModal").classList.remove("hidden");
  }

  closeCardModal() {
    document.getElementById("cardModalOverlay").classList.add("hidden");
    document.getElementById("cardModal").classList.add("hidden");
  }

  openCardEditModal(cardId, event) {
    if (event) event.stopPropagation();
    const card = this.state.cards.find((c) => c.id === cardId);
    if (!card) return;
    document.getElementById("cardForm").reset();
    document.getElementById("cardId").value = card.id;
    document.getElementById("cardName").value = card.name || "";
    document.getElementById("cardLastFour").value = card.last_four || "";
    document.getElementById("cardLimit").value = card.limit || "";
    document.getElementById("cardClosingDay").value = card.closing_day || 10;
    document.getElementById("cardDueDay").value = card.due_day || 20;
    document.getElementById("cardColor").value = card.color || "#6366F1";
    document.getElementById("cardModalTitle").textContent = "Editar cartão";

    document.getElementById("cardModalOverlay").classList.remove("hidden");
    document.getElementById("cardModal").classList.remove("hidden");
  }

  closeCardModal() {
    document.getElementById("cardModalOverlay").classList.add("hidden");
    document.getElementById("cardModal").classList.add("hidden");
  }

  async deleteCard(cardId, event) {
    if (event) event.stopPropagation();
    if (!confirm("Deseja mesmo excluir este cartão? Essa ação não pode ser desfeita.")) return;
    try {
      await this._fetch(`/api/credit-cards/${cardId}`, { method: "DELETE" });
      await this.loadData();
      this.setView(this.state.view);
    } catch (err) {
      alert("Erro ao excluir cartão: " + err.message);
    }
  }

  toggleCardVisibility(cardId, event) {
    if (event) event.stopPropagation();
    this.state.cardVisibility[cardId] = !this.state.cardVisibility[cardId];
    this.renderMoney();
  }

  /* =========================================================================
     Cartão de crédito: criação de novo cartão
     ========================================================================= */
  setupCardCreateModal() {
    const form = document.getElementById("cardCreateForm");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const payload = {
        name: document.getElementById("cardCreateName").value.trim(),
        last_four: document.getElementById("cardCreateLastFour").value.trim(),
        limit: parseFloat(document.getElementById("cardCreateLimit").value.replace(",", ".")),
        closing_day: parseInt(document.getElementById("cardCreateClosingDay").value, 10) || 10,
        due_day: parseInt(document.getElementById("cardCreateDueDay").value, 10) || 20,
        color: document.getElementById("cardCreateColor").value,
      };
      try {
        await this._fetch("/api/credit-cards", { method: "POST", body: JSON.stringify(payload) });
        this.closeCardCreateModal();
        await this.loadData();
        this.setView(this.state.view);
      } catch (err) {
        alert("Erro ao criar cartão: " + err.message);
      }
    });
  }

  openCardCreateModal() {
    document.getElementById("cardCreateForm").reset();
    document.getElementById("cardCreateModalTitle").textContent = "Novo cartão de crédito";
    document.getElementById("cardCreateModalOverlay").classList.remove("hidden");
    document.getElementById("cardCreateModal").classList.remove("hidden");
  }

  closeCardCreateModal() {
    document.getElementById("cardCreateModalOverlay").classList.add("hidden");
    document.getElementById("cardCreateModal").classList.add("hidden");
  }

  /* =========================================================================
     FASE 2: Modal Orçamento (mantido)
     ========================================================================= */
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

  /* =========================================================================
     FASE 2: Modal Fluxo de Caixa (mantido)
     ========================================================================= */
  setupCashflowModal() {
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
        datasets: [{
          label: "Saldo projetado",
          data: daily.map((d) => d.projected_balance),
          borderColor: "#6366F1",
          backgroundColor: "rgba(99, 102, 241, 0.1)",
          fill: true,
          tension: 0.3,
          pointRadius: 0,
        }],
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
          <span class="px-2 py-0.5 rounded text-[10px] font-semibold ${critical ? "bg-[#F43F5E]/20 text-[#F43F5E]" : "bg-[#10B981]/20 text-[#10B981]"}">${critical ? "Crítico" : "OK"}</span>
        </td>
      `;
      tbody.appendChild(row);
    });
    this.renderMoney();
  }

  /* =========================================================================
     Fase 2: Render Metas (goals) atualizada com provisões, regras, reembolsos
     ========================================================================= */
  async renderGoals() {
    await this.loadDashboardExtra();
    this.renderBudgetsList();
    this.renderProvisionListGoals();
    this.renderReimbursementListGoals();
    await this.renderRules();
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

  /* =========================================================================
     Extrato (atualizado com filtro reembolsável)
     ========================================================================= */
  setupFilters() {
    const inputs = ["txFilterMonth", "txFilterType", "txFilterStatus", "txFilterReimbursable", "txFilterSearch"];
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
    const reimb = document.getElementById("txFilterReimbursable").value;
    const search = document.getElementById("txFilterSearch").value;

    const params = new URLSearchParams();
    if (month) params.set("month", month);
    if (type) params.set("type", type);
    if (status) params.set("status", status);
    if (search) params.set("search", search);

    let txs = await this._fetch(`/transactions?${params.toString()}`);

    // Filtro local por reembolsável (o backend não filtra por isso ainda)
    if (reimb === "yes") {
      txs = txs.filter((t) => t.is_reimbursable === 1 || t.is_reimbursable === true);
    } else if (reimb === "no") {
      txs = txs.filter((t) => t.is_reimbursable !== 1 && t.is_reimbursable !== true);
    }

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
      const isReimb = t.is_reimbursable
        ? ` <span class="text-[10px] text-amber-400 block" title="Reembolsável: ${t.reimbursement_person || "—"}">🔄</span>`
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
              <div class="text-sm font-medium text-slate-100 truncate">${this.esc(t.description)}${isInstallment}${isReimb}</div>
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

  /* =========================================================================
     Cartões (Fase 2 mantido)
     ========================================================================= */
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
      const isVisible = this.state.cardVisibility[card.id] === true;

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
            <span class="text-xs text-slate-300 tabular-nums" data-money-raw="${limit}" data-card-id="${card.id}">${isVisible ? formatMoney(limit) : "R$ ••••"}</span>
          </div>
          <div class="w-full progress-track my-2">
            <div class="progress-fill" style="width:${pct}%; background:${pct > 80 ? "#F43F5E" : color}"></div>
          </div>
          <div class="flex justify-between mb-4">
            <span class="text-xs text-slate-400">Usado</span>
            <span class="text-xs font-semibold text-slate-100 tabular-nums" data-money-raw="${used}" data-card-id="${card.id}">${isVisible ? formatMoney(used) : "R$ ••••"}</span>
          </div>
          <div class="flex justify-between">
            <span class="text-xs text-slate-400">Disponível</span>
            <span class="text-xs font-semibold text-emerald-400 tabular-nums" data-money-raw="${avail}" data-card-id="${card.id}">${isVisible ? formatMoney(avail) : "R$ ••••"}</span>
          </div>
        </div>

        <div class="absolute top-4 right-4 z-10 flex gap-1.5">
          <button onclick="app.toggleCardVisibility(${card.id}, event)" class="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-white transition" title="Mostrar / ocultar dados do cartão">
            <i data-lucide="${isVisible ? 'eye' : 'eye-off'}" class="w-4 h-4"></i>
          </button>
          <button onclick="app.openCardEditModal(${card.id}, event)" class="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-white transition" title="Editar cartão">
            <i data-lucide="pencil" class="w-4 h-4"></i>
          </button>
          <button onclick="app.deleteCard(${card.id}, event)" class="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-coral-400 transition" title="Excluir cartão">
            <i data-lucide="trash-2" class="w-4 h-4"></i>
          </button>
        </div>
      `;
      grid.appendChild(el);
    });
    lucide.createIcons();
    this.renderMoney();
  }

  /* =========================================================================
     Utilitários
     ========================================================================= */
  esc(s) {
    const div = document.createElement("div");
    div.textContent = s;
    return div.innerHTML;
  }

  escJs(s) {
    return String(s).replace(/'/g, "\\'");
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

/* ========================================================================= Service Worker Registration ========================================================================= */

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").then((reg) => {
      console.log("Service Worker registrado:", reg.scope);
    }).catch((err) => {
      console.error("Falha ao registrar SW:", err);
    });
  });
}
