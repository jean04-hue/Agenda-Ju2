/**
 * tabela.js — Dashboard de Relatórios conectado ao Supabase (REST Nativo)
 */

const SUPABASE_URL = 'https://rxvyviobnjhxxgdqrsnj.supabase.co';
const SUPABASE_KEY = 'sb_publishable_mBRRtDwsUCKJl8DLJmz_3g_bnz492DF'; // <-- Cole sua chave sb_publishable_... aqui

const db = {
  async select(table) {
    try {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?select=*`, {
        method: 'GET',
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json'
        }
      });
      if (!res.ok) {
        const errText = await res.text();
        return { data: null, error: { message: errText || res.statusText } };
      }
      const data = await res.json();
      return { data, error: null };
    } catch (e) {
      return { data: null, error: { message: e.message } };
    }
  }
};

const TabelaApp = (() => {
  let allTasks = [];
  let clientsMap = {};
  let procsMap = {};
  let currentMode = 'day'; // 'day' | 'week' | 'month' | 'year' | 'range'
  let lastFilteredItems = [];

  const pad = n => String(n).padStart(2, '0');
  const formatCurrency = v => `R$ ${Number(v || 0).toFixed(2).replace('.', ',')}`;
  const formatDateBR = d => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
  const formatTime = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  // DOM Elements
  const chips = {
    day: document.getElementById('filterDay'),
    week: document.getElementById('filterWeek'),
    month: document.getElementById('filterMonth'),
    year: document.getElementById('filterYear'),
    range: document.getElementById('filterRange')
  };

  const datePicker = document.getElementById('datePicker');
  const dateStart = document.getElementById('dateStart');
  const dateEnd = document.getElementById('dateEnd');
  const btnApply = document.getElementById('btnApply');
  const btnReload = document.getElementById('btnReload');

  const totalConcludedEl = document.getElementById('totalConcluded');
  const totalCanceledEl = document.getElementById('totalCanceled');
  const totalPendingEl = document.getElementById('totalPending');
  const totalServicesEl = document.getElementById('totalServices');
  const reportRangeLabel = document.getElementById('reportRangeLabel');
  const reportTable = document.getElementById('reportTable');

  const btnExportCSV = document.getElementById('btnExportCSV');
  const btnOpenMain = document.getElementById('btnOpenMain');

  async function fetchData() {
    reportTable.innerHTML = '<div style="padding:18px;color:var(--muted);text-align:center;">Carregando dados do banco...</div>';
    const [resClients, resProcs, resTasks] = await Promise.all([
      db.select('clients'),
      db.select('procedures'),
      db.select('tasks')
    ]);

    if (resClients.error) console.error('Erro clientes:', resClients.error);
    if (resProcs.error) console.error('Erro procedimentos:', resProcs.error);
    if (resTasks.error) console.error('Erro tarefas:', resTasks.error);

    clientsMap = {};
    (resClients.data || []).forEach(c => { clientsMap[c.id] = c; });

    procsMap = {};
    (resProcs.data || []).forEach(p => { procsMap[p.id] = p; });

    allTasks = (resTasks.data || []).map(row => ({
      id: row.id,
      clientId: row.client_id,
      procId: row.proc_id,
      startDate: new Date(row.start_iso),
      durationMin: Number(row.duration_min),
      price: Number(row.price),
      done: Boolean(row.done),
      canceled: Boolean(row.canceled),
      cancelReason: row.cancel_reason || ''
    }));
  }

  function setMode(mode) {
    currentMode = mode;
    Object.keys(chips).forEach(k => {
      chips[k].classList.toggle('active', k === mode);
    });
    if (mode === 'range') {
      datePicker.style.display = 'none';
      dateStart.style.display = 'inline-block';
      dateEnd.style.display = 'inline-block';
    } else {
      datePicker.style.display = 'inline-block';
      dateStart.style.display = 'none';
      dateEnd.style.display = 'none';
    }
    applyFilter();
  }

  function getDateRange() {
    if (currentMode === 'range') {
      if (!dateStart.value || !dateEnd.value) return null;
      const from = new Date(dateStart.value + 'T00:00:00');
      const to = new Date(dateEnd.value + 'T23:59:59');
      return { from, to, label: `${formatDateBR(from)} até ${formatDateBR(to)}` };
    }

    if (!datePicker.value) return null;
    const base = new Date(datePicker.value + 'T00:00:00');

    if (currentMode === 'day') {
      const from = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 0, 0, 0);
      const to = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 23, 59, 59);
      return { from, to, label: `Dia ${formatDateBR(from)}` };
    }

    if (currentMode === 'week') {
      const dow = base.getDay();
      const from = new Date(base.getFullYear(), base.getMonth(), base.getDate() - dow, 0, 0, 0);
      const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 6, 23, 59, 59);
      return { from, to, label: `Semana: ${formatDateBR(from)} a ${formatDateBR(to)}` };
    }

    if (currentMode === 'month') {
      const from = new Date(base.getFullYear(), base.getMonth(), 1, 0, 0, 0);
      const to = new Date(base.getFullYear(), base.getMonth() + 1, 0, 23, 59, 59);
      const mName = from.toLocaleString('pt-BR', { month: 'long' });
      return { from, to, label: `${mName.charAt(0).toUpperCase() + mName.slice(1)} de ${from.getFullYear()}` };
    }

    if (currentMode === 'year') {
      const from = new Date(base.getFullYear(), 0, 1, 0, 0, 0);
      const to = new Date(base.getFullYear(), 11, 31, 23, 59, 59);
      return { from, to, label: `Ano de ${from.getFullYear()}` };
    }

    return null;
  }

  function applyFilter() {
    const range = getDateRange();
    if (!range) {
      reportRangeLabel.textContent = 'Selecione uma data válida';
      reportTable.innerHTML = '';
      return;
    }

    reportRangeLabel.textContent = range.label;

    const filtered = allTasks
      .filter(t => t.startDate >= range.from && t.startDate <= range.to)
      .sort((a, b) => a.startDate - b.startDate);

    lastFilteredItems = filtered;

    let sumConcluded = 0;
    let countCanceled = 0;
    let countPending = 0;

    filtered.forEach(t => {
      if (t.canceled) {
        countCanceled++;
      } else if (t.done) {
        sumConcluded += t.price;
      } else {
        countPending++;
      }
    });

    totalConcludedEl.textContent = formatCurrency(sumConcluded);
    totalCanceledEl.textContent = String(countCanceled);
    totalPendingEl.textContent = String(countPending);
    totalServicesEl.textContent = String(filtered.length);

    renderTable(filtered);
  }

  function renderTable(items) {
    reportTable.innerHTML = '';
    if (!items.length) {
      reportTable.innerHTML = '<div style="padding:18px;color:var(--muted);text-align:center;">Nenhum registro encontrado neste período.</div>';
      return;
    }

    items.forEach(t => {
      const cName = (clientsMap[t.clientId] || {}).name || 'Cliente removido';
      const pName = (procsMap[t.procId] || {}).name || 'Procedimento';
      const initials = cName.slice(0, 2).toUpperCase();

      let badgeHtml = '<span class="badge pending">Pendente</span>';
      if (t.canceled) badgeHtml = '<span class="badge cancel">Cancelado</span>';
      else if (t.done) badgeHtml = '<span class="badge done">Concluído</span>';

      const row = document.createElement('div');
      row.className = 'row';
      row.innerHTML = `
        <div class="left">
          <div class="avatar">${initials}</div>
          <div class="meta">
            <div class="name">${cName} — ${pName}</div>
            <div class="proc">${formatDateBR(t.startDate)} às ${formatTime(t.startDate)} • ${t.durationMin} min</div>
            ${t.canceled ? `<div class="reason">Motivo: ${t.cancelReason || 'Não informado'}</div>` : ''}
          </div>
        </div>
        <div class="right">
          ${badgeHtml}
          <div>${t.canceled ? '-' : formatCurrency(t.price)}</div>
        </div>
      `;
      reportTable.appendChild(row);
    });
  }

  function exportCSV() {
    if (!lastFilteredItems.length) {
      alert('Não há dados para exportar neste filtro.');
      return;
    }
    const headers = ['Data', 'Hora', 'Cliente', 'Procedimento', 'Duracao_Min', 'Valor', 'Status', 'Motivo_Cancelamento'];
    const lines = [headers.join(';')];

    lastFilteredItems.forEach(t => {
      const cName = (clientsMap[t.clientId] || {}).name || '';
      const pName = (procsMap[t.procId] || {}).name || '';
      const status = t.canceled ? 'Cancelado' : (t.done ? 'Concluido' : 'Pendente');
      lines.push([
        formatDateBR(t.startDate),
        formatTime(t.startDate),
        `"${cName}"`,
        `"${pName}"`,
        t.durationMin,
        t.price.toFixed(2).replace('.', ','),
        status,
        `"${t.cancelReason || ''}"`
      ].join(';'));
    });

    const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `relatorio-agenda-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function init() {
    const todayStr = new Date().toISOString().slice(0, 10);
    datePicker.value = todayStr;
    dateStart.value = todayStr;
    dateEnd.value = todayStr;

    Object.keys(chips).forEach(k => {
      chips[k].addEventListener('click', () => setMode(k));
    });

    btnApply.addEventListener('click', applyFilter);
    btnReload.addEventListener('click', async () => {
      await fetchData();
      applyFilter();
    });
    btnExportCSV.addEventListener('click', exportCSV);
    btnOpenMain.addEventListener('click', () => {
      window.location.href = 'index.html';
    });

    await fetchData();
    applyFilter();
  }

  return { init };
})();

TabelaApp.init();
