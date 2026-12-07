/* app.js — Manicure v7 (PWA + Auth JWT + Configurações + Aba Eu + E-mail Resend) */

// ATENÇÃO: a URL precisa ter o ID do seu projeto, ex.: https://abcdefgh.supabase.co
const SUPABASE_URL = 'https://rxvyviobnjhxxgdqrsnj.supabase.co';
const SUPABASE_KEY = 'sb_publishable_mBRRtDwsUCKJl8DLJmz_3g_bnz492DF';
const AUTH_STORAGE_KEY = 'ajullya_auth_session_v1';
const MAILER_WORKER_URL = ''; // <-- Cole aqui a URL do seu Worker de e-mail, se houver

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(err => console.warn('SW:', err));
  });
}

/* --- UTIL: escapar HTML (evita quebra/injeção em innerHTML) --- */
function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* --- AUTH --- */
let refreshPromise = null; // evita várias renovações simultâneas do token

const auth = {
  getSession() {
    try { return JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY) || 'null'); } catch (e) { return null; }
  },
  saveSession(data) {
    const old = this.getSession();
    const expiresAt = Date.now() + ((data.expires_in || 3600) - 60) * 1000;
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: expiresAt,
      user: data.user || (old && old.user) || null
    }));
  },
  logout() {
    localStorage.removeItem(AUTH_STORAGE_KEY);
    window.location.reload();
  },
  async login(email, password) {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { 'apikey': SUPABASE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    let data = {};
    try { data = await res.json(); } catch (e) { /* resposta sem JSON */ }
    if (!res.ok) throw new Error(data.error_description || data.msg || data.error || 'Falha no login');
    this.saveSession(data);
    return data;
  },
  async getValidToken() {
    const session = this.getSession();
    if (!session) return null;
    if (Date.now() < session.expires_at) return session.access_token;

    if (!refreshPromise) {
      refreshPromise = (async () => {
        try {
          const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
            method: 'POST',
            headers: { 'apikey': SUPABASE_KEY, 'Content-Type': 'application/json' },
            body: JSON.stringify({ refresh_token: session.refresh_token })
          });
          if (!res.ok) return { fatal: true };
          const data = await res.json();
          this.saveSession(data);
          return { token: data.access_token };
        } catch (e) {
          return { network: true }; // sem internet: não derruba a sessão
        }
      })().finally(() => { refreshPromise = null; });
    }

    const r = await refreshPromise;
    if (r.token) return r.token;
    if (r.fatal) this.logout();
    return null;
  }
};

/* --- BANCO (Supabase REST) --- */
const db = {
  async req(path, method = 'GET', body = null, extraHeaders = {}) {
    const token = await auth.getValidToken();
    if (!token) {
      if (!auth.getSession()) auth.logout();
      return { data: null, error: { message: 'Sessão expirada' } };
    }

    const headers = {
      'apikey': SUPABASE_KEY,
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Prefer': 'return=representation',
      ...extraHeaders
    };

    const opts = { method, headers };
    if (body !== null) opts.body = JSON.stringify(body);

    try {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, opts);
      if (res.status === 401) { auth.logout(); return { data: null, error: { message: 'Não autorizado' } }; }
      if (!res.ok) {
        const errText = await res.text();
        return { data: null, error: { message: errText || res.statusText } };
      }
      const text = await res.text();
      const data = text ? JSON.parse(text) : null;
      return { data, error: null };
    } catch (e) {
      return { data: null, error: { message: e.message } };
    }
  },
  // Busca paginada (o Supabase limita a 1000 linhas por requisição)
  async select(table) {
    const pageSize = 1000;
    let all = [];
    let offset = 0;
    while (true) {
      const { data, error } = await this.req(`${table}?select=*&order=id.asc&limit=${pageSize}&offset=${offset}`, 'GET');
      if (error) return { data: null, error };
      const rows = data || [];
      all = all.concat(rows);
      if (rows.length < pageSize) break;
      offset += pageSize;
    }
    return { data: all, error: null };
  },
  insert(table, row) { return this.req(table, 'POST', row); },
  upsert(table, row) { return this.req(table, 'POST', row, { 'Prefer': 'resolution=merge-duplicates,return=representation' }); },
  update(table, id, fields) { return this.req(`${table}?id=eq.${encodeURIComponent(id)}`, 'PATCH', fields); },
  updateByFilter(table, filterQuery, fields) { return this.req(`${table}?${filterQuery}`, 'PATCH', fields); },
  remove(table, id) { return this.req(`${table}?id=eq.${encodeURIComponent(id)}`, 'DELETE'); }
};

const locale = 'pt-BR';
const PIXELS_PER_MIN = 1;

let appSettings = {
  id: 'default',
  startHour: 8,
  endHour: 23,
  bufferMin: 0,
  studioName: 'Agenda da Ajullya'
};

let cacheTasks = {};
let cacheClients = {};
let cacheProcs = {};
let cachePackages = {};
let deferredInstallPrompt = null;

function pad(n) { return String(n).padStart(2, '0'); }
function parseLocalDT(v) {
  if (!v) return null;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const [y, m, d] = v.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  return new Date(v);
}
function toLocalDTInput(d) {
  if (!d) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function startOfMonth(d) { return new Date(d.getFullYear(), d.getMonth(), 1); }
function addMinutes(d, m) { return new Date(d.getTime() + m * 60000); }
function addDays(d, days) { const nd = new Date(d.getTime()); nd.setDate(nd.getDate() + days); return nd; }
function formatDateKey(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function formatDateBR(d) { return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`; }
function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
function formatCurrency(v) { return `R$ ${Number(v || 0).toFixed(2).replace('.', ',')}`; }
function formatDurationLabel(m) { if (m < 60) return `${m} min`; const h = Math.floor(m / 60), mm = m % 60; return mm === 0 ? `${h} h` : `${h} h ${mm} min`; }
function toTimeLabel(d) { return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }

/* --- SINCRONIZAÇÃO --- */
// Retorna true se todas as consultas funcionaram
async function syncAllFromSupabase() {
  const [resClients, resProcs, resTasks, resSettings, resPackages] = await Promise.all([
    db.select('clients'),
    db.select('procedures'),
    db.select('tasks'),
    db.select('settings'),
    db.select('packages')
  ]);

  const errors = [resClients.error, resProcs.error, resTasks.error, resSettings.error, resPackages.error].filter(Boolean);
  if (errors.length > 0) {
    console.error('Erro ao sincronizar dados do Supabase:', errors);
  }

  if (resSettings.data && resSettings.data.length > 0) {
    const s = resSettings.data[0];
    appSettings = {
      id: s.id || 'default',
      startHour: Number(s.start_hour ?? 8),
      endHour: Number(s.end_hour ?? 23),
      bufferMin: Number(s.buffer_min ?? 0),
      studioName: s.studio_name || 'Agenda da Ajullya'
    };
  }
  applySettingsToUI();

  cacheClients = {};
  (resClients.data || []).forEach(c => { cacheClients[c.id] = c; });

  cacheProcs = {};
  (resProcs.data || []).forEach(p => {
    cacheProcs[p.id] = { id: p.id, name: p.name, price: Number(p.price), duration: Number(p.duration) };
  });

  cachePackages = {};
  (resPackages.data || []).forEach(pk => {
    cachePackages[pk.id] = {
      id: pk.id,
      clientId: pk.client_id,
      procId: pk.proc_id,
      totalPrice: Number(pk.total_price),
      startISO: pk.start_iso,
      canceled: Boolean(pk.canceled),
      cancelReason: pk.cancel_reason || ''
    };
  });

  cacheTasks = {};
  (resTasks.data || []).forEach(row => {
    if (row.canceled) return;
    const t = {
      id: row.id,
      clientId: row.client_id,
      procId: row.proc_id,
      startISO: row.start_iso,
      durationMin: Number(row.duration_min),
      price: Number(row.price),
      done: Boolean(row.done),
      canceled: false,
      packageId: row.package_id || null,
      sessionNumber: row.session_number ? Number(row.session_number) : null
    };
    const k = formatDateKey(new Date(t.startISO));
    if (!Array.isArray(cacheTasks[k])) cacheTasks[k] = [];
    cacheTasks[k].push(t);
  });

  return errors.length === 0;
}

async function seedIfEmpty() {
  if (Object.keys(cacheProcs).length === 0) {
    const defaultProcs = [
      { id: 'proc_mao', name: 'Mão', price: 35, duration: 45 },
      { id: 'proc_pe', name: 'Pé', price: 40, duration: 45 },
      { id: 'proc_pe_mao', name: 'Pé e Mão', price: 70, duration: 90 }
    ];
    const { error } = await db.upsert('procedures', defaultProcs);
    if (!error) {
      defaultProcs.forEach(p => { cacheProcs[p.id] = p; });
    }
  }
}

function applySettingsToUI() {
  document.title = appSettings.studioName;
  const headerEl = document.getElementById('drawerStudioHeader');
  const profTitle = document.getElementById('profileStudioTitle');
  const meHours = document.getElementById('meHoursLabel');
  if (headerEl) headerEl.textContent = appSettings.studioName;
  if (profTitle) profTitle.textContent = appSettings.studioName;
  if (meHours) meHours.textContent = `${pad(appSettings.startHour)}:00 - ${pad(appSettings.endHour)}:00`;
}

function loadTasks() { return cacheTasks; }
function loadClients() { return cacheClients; }
function loadProcs() { return cacheProcs; }

/* --- ELEMENTOS DO DOM --- */
const loginOverlay = document.getElementById('loginOverlay');
const appContainer = document.getElementById('app');
const loginForm = document.getElementById('loginForm');
const loginEmail = document.getElementById('loginEmail');
const loginPassword = document.getElementById('loginPassword');
const loginError = document.getElementById('loginError');
const btnLoginSubmit = document.getElementById('btnLoginSubmit');

const monthLabel = document.getElementById('monthLabel');
const daysGrid = document.getElementById('daysGrid');
const calendarCard = document.getElementById('calendarCard');

const selectClient = document.getElementById('selectClient');
const selectProcedure = document.getElementById('selectProcedure');
const inputStart = document.getElementById('inputStart');
const selectDuration = document.getElementById('selectDuration');
const inputPrice = document.getElementById('inputPrice');
const modalBackdrop = document.getElementById('modalBackdrop');
const modalTitle = document.getElementById('modalTitle');
const btnSave = document.getElementById('btnSave');
const btnCancel = document.getElementById('btnCancel');

const tasksContainer = document.getElementById('tasksContainer');
const tableView = document.getElementById('tableView');
const meView = document.getElementById('meView');
const fab = document.getElementById('fab');
const btnCollapse = document.getElementById('btn-collapse');
const drawer = document.getElementById('drawer');
const drawerBackdrop = document.getElementById('drawerBackdrop');
const btnHamburger = document.getElementById('btn-hamburger');
const tableDayLabel = document.getElementById('tableDayLabel');
const timelineLabels = document.getElementById('timelineLabels');
const timelineGrid = document.getElementById('timelineGrid');
const tablePrevDay = document.getElementById('tablePrevDay');
const tableNextDay = document.getElementById('tableNextDay');
const drawerClientsBtn = document.getElementById('drawer-clients-btn');
const drawerProcsBtn = document.getElementById('drawer-procs-btn');
const drawerPackagesBtn = document.getElementById('drawer-packages-btn');
const drawerReportBtn = document.getElementById('drawer-report-btn');
const drawerSettingsBtn = document.getElementById('drawer-settings-btn');
const drawerLogoutBtn = document.getElementById('drawer-logout-btn');
const drawerContentBackdrop = document.getElementById('drawerContentBackdrop');
const drawerContent = document.getElementById('drawerContent');
const clientsView = document.getElementById('clientsView');
const procsView = document.getElementById('procsView');
const packagesView = document.getElementById('packagesView');
const clientName = document.getElementById('clientName');
const clientPhone = document.getElementById('clientPhone');
const clientEmail = document.getElementById('clientEmail');
const btnAddClient = document.getElementById('btnAddClient');
const clientsTable = document.getElementById('clientsTable');
const procName = document.getElementById('procName');
const procPrice = document.getElementById('procPrice');
const procDuration = document.getElementById('procDuration');
const btnAddProc = document.getElementById('btnAddProc');
const procsTable = document.getElementById('procsTable');
const pkgClient = document.getElementById('pkgClient');
const pkgProcedure = document.getElementById('pkgProcedure');
const pkgTotalPrice = document.getElementById('pkgTotalPrice');
const pkgStart = document.getElementById('pkgStart');
const btnAddPackage = document.getElementById('btnAddPackage');
const packagesTable = document.getElementById('packagesTable');
const deleteBackdrop = document.getElementById('deleteBackdrop');
const inputCancelReason = document.getElementById('inputCancelReason');
const btnConfirmDelete = document.getElementById('btnConfirmDelete');
const restNotice = document.getElementById('restNotice');
const restNoticeText = document.getElementById('restNoticeText');
const noticeClose = document.getElementById('noticeClose');
const settingsBackdrop = document.getElementById('settingsBackdrop');
const cfgStudioName = document.getElementById('cfgStudioName');
const cfgStartHour = document.getElementById('cfgStartHour');
const cfgEndHour = document.getElementById('cfgEndHour');
const cfgBufferMin = document.getElementById('cfgBufferMin');
const btnCancelSettings = document.getElementById('btnCancelSettings');
const btnSaveSettings = document.getElementById('btnSaveSettings');
const btnMore = document.getElementById('btn-more');
const moreMenu = document.getElementById('moreMenu');
const moreToday = document.getElementById('more-today');
const moreSync = document.getElementById('more-sync');
const moreInstall = document.getElementById('more-install');
const moreReport = document.getElementById('more-report');

/* --- PWA: INSTALAÇÃO --- */
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  if (moreInstall) moreInstall.style.display = 'flex';
  const btnInstallMe = document.getElementById('meBtnInstall');
  if (btnInstallMe) btnInstallMe.style.display = 'block';
});

async function triggerInstallPWA() {
  if (!deferredInstallPrompt) {
    alert('Para instalar: toque no menu do navegador (Compartilhar no iPhone ou 3 pontinhos no Android) e escolha "Adicionar à Tela Inicial".');
    return;
  }
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  if (moreInstall) moreInstall.style.display = 'none';
  const btnInstallMe = document.getElementById('meBtnInstall');
  if (btnInstallMe) btnInstallMe.style.display = 'none';
}

/* --- LOGIN / LOGOUT --- */
if (loginForm) {
  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    loginError.style.display = 'none';
    btnLoginSubmit.disabled = true;
    btnLoginSubmit.textContent = 'Entrando...';
    try {
      await auth.login(loginEmail.value.trim(), loginPassword.value);
      loginOverlay.style.display = 'none';
      appContainer.style.display = 'flex';
      await startApp();
    } catch (err) {
      loginError.textContent = err.message || 'E-mail ou senha inválidos.';
      loginError.style.display = 'block';
    } finally {
      btnLoginSubmit.disabled = false;
      btnLoginSubmit.textContent = 'Entrar';
    }
  });
}

if (drawerLogoutBtn) {
  drawerLogoutBtn.addEventListener('click', () => {
    if (confirm('Deseja sair da conta?')) auth.logout();
  });
}

let currentDate = new Date();
let selectedDate = new Date();
let collapsed = false;
let editingTaskMeta = null;
let taskToDelete = null;

function buildDurationOptions(sel) {
  if (!sel) return;
  sel.innerHTML = '';
  for (let m = 15; m <= 12 * 60; m += 15) {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = formatDurationLabel(m);
    sel.appendChild(opt);
  }
}
buildDurationOptions(selectDuration);
buildDurationOptions(procDuration);

function buildHourOptions() {
  if (!cfgStartHour || !cfgEndHour) return;
  cfgStartHour.innerHTML = '';
  cfgEndHour.innerHTML = '';
  for (let h = 5; h <= 23; h++) {
    const o1 = document.createElement('option'); o1.value = h; o1.textContent = `${pad(h)}:00`; cfgStartHour.appendChild(o1);
    const o2 = document.createElement('option'); o2.value = h; o2.textContent = `${pad(h)}:00`; cfgEndHour.appendChild(o2);
  }
}
buildHourOptions();

/* --- CONFIGURAÇÕES --- */
function openSettingsModal() {
  drawer.classList.remove('open');
  drawerBackdrop.style.display = 'none';
  cfgStudioName.value = appSettings.studioName;
  cfgStartHour.value = String(appSettings.startHour);
  cfgEndHour.value = String(appSettings.endHour);
  cfgBufferMin.value = String(appSettings.bufferMin);
  settingsBackdrop.style.display = 'flex';
}

if (btnCancelSettings) {
  btnCancelSettings.addEventListener('click', () => { settingsBackdrop.style.display = 'none'; });
}

if (btnSaveSettings) {
  btnSaveSettings.addEventListener('click', async () => {
    const startH = Number(cfgStartHour.value);
    const endH = Number(cfgEndHour.value);
    if (endH <= startH) { alert('O horário de encerramento deve ser maior que o de início.'); return; }
    const newSettings = {
      id: 'default',
      studio_name: (cfgStudioName.value || '').trim() || 'Agenda da Ajullya',
      start_hour: startH,
      end_hour: endH,
      buffer_min: Math.max(0, Number(cfgBufferMin.value) || 0)
    };
    btnSaveSettings.disabled = true;
    const { error } = await db.upsert('settings', newSettings);
    btnSaveSettings.disabled = false;
    if (error) { alert('Erro ao salvar configurações: ' + error.message); return; }
    appSettings = {
      id: 'default',
      studioName: newSettings.studio_name,
      startHour: newSettings.start_hour,
      endHour: newSettings.end_hour,
      bufferMin: newSettings.buffer_min
    };
    applySettingsToUI();
    settingsBackdrop.style.display = 'none';
    renderDayTableIfOpen();
  });
}

/* --- ABA EU --- */
function renderMeView() {
  const session = auth.getSession();
  const emailEl = document.getElementById('profileUserEmail');
  if (emailEl) {
    emailEl.textContent = (session && session.user && session.user.email) ? session.user.email : 'Conta conectada';
  }
  const now = new Date();
  const ym = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  let monthTotal = 0;
  let monthCount = 0;
  Object.keys(cacheTasks).forEach(k => {
    if (k.startsWith(ym) && Array.isArray(cacheTasks[k])) {
      cacheTasks[k].forEach(t => {
        monthCount++;
        if (t.done) monthTotal += Number(t.price) || 0;
      });
    }
  });
  const elMonthTotal = document.getElementById('meMonthTotal');
  const elMonthCount = document.getElementById('meMonthCount');
  const elClientsCount = document.getElementById('meClientsCount');
  const elHoursLabel = document.getElementById('meHoursLabel');
  if (elMonthTotal) elMonthTotal.textContent = formatCurrency(monthTotal);
  if (elMonthCount) elMonthCount.textContent = String(monthCount);
  if (elClientsCount) elClientsCount.textContent = String(Object.keys(cacheClients).length);
  if (elHoursLabel) elHoursLabel.textContent = `${pad(appSettings.startHour)}:00 - ${pad(appSettings.endHour)}:00`;
}

const meBtnInstall = document.getElementById('meBtnInstall');
const meBtnSettings = document.getElementById('meBtnSettings');
const meBtnLogout = document.getElementById('meBtnLogout');
if (meBtnInstall) meBtnInstall.addEventListener('click', triggerInstallPWA);
if (meBtnSettings) meBtnSettings.addEventListener('click', openSettingsModal);
if (meBtnLogout) {
  meBtnLogout.addEventListener('click', () => {
    if (confirm('Deseja sair da conta?')) auth.logout();
  });
}

/* --- MENU "MAIS" --- */
if (btnMore && moreMenu) {
  btnMore.addEventListener('click', (e) => { e.stopPropagation(); moreMenu.classList.toggle('open'); });
  document.addEventListener('click', () => { moreMenu.classList.remove('open'); });
}
if (moreToday) {
  moreToday.addEventListener('click', () => {
    selectedDate = new Date();
    currentDate = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1);
    renderCalendar(); renderTasksForSelectedDay(); renderDayTableIfOpen();
  });
}
if (moreSync) {
  moreSync.addEventListener('click', async () => {
    const ok = await syncAllFromSupabase();
    refreshClientOptions(); refreshProcedureOptions(); refreshClientsTable(); refreshProcsTable(); refreshPackagesTable();
    renderCalendar(); renderTasksForSelectedDay(); renderDayTableIfOpen(); renderMeView();
    alert(ok ? 'Dados sincronizados com o banco!' : 'Ocorreram erros ao sincronizar. Verifique sua conexão.');
  });
}
if (moreInstall) moreInstall.addEventListener('click', triggerInstallPWA);
if (moreReport) moreReport.addEventListener('click', () => { window.location.href = 'tabela.html'; });

/* --- CLIENTES, PROCEDIMENTOS E PACOTES --- */
function refreshClientOptions() {
  const clients = loadClients();
  const sorted = Object.values(clients).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  [selectClient, pkgClient].forEach(sel => {
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = '<option value="">Selecione a cliente...</option>';
    sorted.forEach(c => {
      const opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = c.name;
      sel.appendChild(opt);
    });
    if (prev && clients[prev]) sel.value = prev;
  });
}

function refreshProcedureOptions() {
  const procs = loadProcs();
  const sorted = Object.values(procs).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  [selectProcedure, pkgProcedure].forEach(sel => {
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = '<option value="">Selecione o procedimento...</option>';
    sorted.forEach(p => {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `${p.name} (${formatCurrency(p.price)})`;
      sel.appendChild(opt);
    });
    if (prev && procs[prev]) sel.value = prev;
  });
}

function refreshClientsTable() {
  if (!clientsTable) return;
  const tbody = clientsTable.querySelector('tbody') || clientsTable;
  tbody.innerHTML = '';
  const list = Object.values(loadClients()).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  list.forEach(c => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${esc(c.name || '')}</td>
      <td>${esc(c.phone || '-')}</td>
      <td>${esc(c.email || '-')}</td>
      <td><button class="icon-btn" title="Excluir">✕</button></td>
    `;
    tr.querySelector('button').addEventListener('click', async () => {
      if (!confirm(`Excluir cliente ${c.name}?`)) return;
      const { error } = await db.remove('clients', c.id);
      if (error) { alert('Erro ao excluir cliente: ' + error.message); return; }
      delete cacheClients[c.id];
      refreshClientsTable();
      refreshClientOptions();
    });
    tbody.appendChild(tr);
  });
}

function refreshProcsTable() {
  if (!procsTable) return;
  const tbody = procsTable.querySelector('tbody') || procsTable;
  tbody.innerHTML = '';
  const list = Object.values(loadProcs()).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  list.forEach(p => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${esc(p.name || '')}</td>
      <td>${formatCurrency(p.price)}</td>
      <td>${formatDurationLabel(p.duration)}</td>
      <td><button class="icon-btn" title="Excluir">✕</button></td>
    `;
    tr.querySelector('button').addEventListener('click', async () => {
      if (!confirm(`Excluir procedimento ${p.name}?`)) return;
      const { error } = await db.remove('procedures', p.id);
      if (error) { alert('Erro ao excluir procedimento: ' + error.message); return; }
      delete cacheProcs[p.id];
      refreshProcsTable();
      refreshProcedureOptions();
    });
    tbody.appendChild(tr);
  });
}

function refreshPackagesTable() {
  if (!packagesTable) return;
  const tbody = packagesTable.querySelector('tbody') || packagesTable;
  tbody.innerHTML = '';
  const clients = loadClients();
  const procs = loadProcs();
  const list = Object.values(cachePackages).filter(pk => !pk.canceled)
    .sort((a, b) => new Date(b.startISO) - new Date(a.startISO));
  list.forEach(pk => {
    const cname = (clients[pk.clientId] || {}).name || 'Cliente';
    const pname = (procs[pk.procId] || {}).name || 'Procedimento';
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${esc(cname)}</td>
      <td>${esc(pname)}</td>
      <td>${formatDateBR(new Date(pk.startISO))}</td>
      <td>${formatCurrency(pk.totalPrice)}</td>
      <td><button class="icon-btn" title="Cancelar pacote">Cancelar</button></td>
    `;
    tr.querySelector('button').addEventListener('click', async () => {
      if (!confirm(`Cancelar o pacote inteiro de ${cname} (todas as 4 sessões)?`)) return;
      const reasonInput = prompt('Motivo do cancelamento do pacote:', 'Cancelado pelo usuário');
      if (reasonInput === null) return; // usuário desistiu
      const reason = reasonInput.trim() || 'Cancelado pelo usuário';

      const { error: pkgErr } = await db.update('packages', pk.id, { canceled: true, cancel_reason: reason });
      if (pkgErr) { alert('Erro ao cancelar pacote: ' + pkgErr.message); return; }

      const { error: tasksErr } = await db.updateByFilter('tasks', `package_id=eq.${encodeURIComponent(pk.id)}`, {
        canceled: true,
        cancel_reason: reason,
        canceled_at: new Date().toISOString()
      });
      if (tasksErr) { alert('Pacote cancelado, mas houve erro ao cancelar as sessões: ' + tasksErr.message); }

      pk.canceled = true;
      Object.keys(cacheTasks).forEach(k => {
        cacheTasks[k] = cacheTasks[k].filter(t => t.packageId !== pk.id);
        if (cacheTasks[k].length === 0) delete cacheTasks[k];
      });
      refreshPackagesTable();
      renderCalendar();
      renderTasksForSelectedDay();
      renderDayTableIfOpen();
    });
    tbody.appendChild(tr);
  });
}

if (btnAddClient) {
  btnAddClient.addEventListener('click', async () => {
    const name = (clientName.value || '').trim();
    if (!name) { alert('Nome obrigatório'); return; }
    const phone = (clientPhone.value || '').trim();
    const email = clientEmail ? (clientEmail.value || '').trim() : '';
    const id = 'cli_' + Date.now().toString(36);
    const row = { id, name, phone, email };
    btnAddClient.disabled = true;
    const { error } = await db.insert('clients', row);
    btnAddClient.disabled = false;
    if (error) { alert('Erro ao salvar cliente: ' + error.message); return; }
    cacheClients[id] = row;
    clientName.value = '';
    clientPhone.value = '';
    if (clientEmail) clientEmail.value = '';
    refreshClientsTable();
    refreshClientOptions();
  });
}

if (btnAddProc) {
  btnAddProc.addEventListener('click', async () => {
    const name = (procName.value || '').trim();
    const price = Number(procPrice.value);
    const duration = Number(procDuration.value) || 60;
    if (!name) { alert('Nome do procedimento obrigatório'); return; }
    if (procPrice.value === '' || isNaN(price) || price < 0) { alert('Informe um preço válido'); return; }
    const id = 'proc_' + Date.now().toString(36);
    const row = { id, name, price, duration };
    btnAddProc.disabled = true;
    const { error } = await db.insert('procedures', row);
    btnAddProc.disabled = false;
    if (error) { alert('Erro ao salvar procedimento: ' + error.message); return; }
    cacheProcs[id] = row;
    procName.value = '';
    procPrice.value = '';
    refreshProcsTable();
    refreshProcedureOptions();
  });
}

if (btnAddPackage) {
  btnAddPackage.addEventListener('click', async () => {
    const clientId = pkgClient.value;
    const procId = pkgProcedure.value;
    const totalPrice = Number(pkgTotalPrice.value);
    const startVal = pkgStart.value;

    if (!clientId) { alert('Selecione a cliente do pacote.'); return; }
    if (!procId) { alert('Selecione o procedimento do pacote.'); return; }
    if (!startVal) { alert('Escolha a data e hora da 1ª sessão.'); return; }
    if (pkgTotalPrice.value === '' || isNaN(totalPrice) || totalPrice < 0) { alert('Informe o valor total do pacote.'); return; }

    const proc = loadProcs()[procId];
    const durationMin = proc ? Number(proc.duration) : 60;
    const firstDT = parseLocalDT(startVal);

    if (!isStartAllowed(firstDT)) {
      alert(`O horário deve estar dentro do expediente (${pad(appSettings.startHour)}:00 às ${pad(appSettings.endHour)}:00).`);
      return;
    }

    const pkgId = 'pkg_' + Date.now().toString(36);
    const plannedTasks = [];

    for (let i = 0; i < 4; i++) {
      const sessionDT = addDays(firstDT, i * 7);
      const sessionNum = i + 1;
      const tObj = {
        id: `${pkgId}_s${sessionNum}`,
        clientId,
        procId,
        startISO: sessionDT.toISOString(),
        durationMin,
        price: i === 0 ? totalPrice : 0,
        done: false,
        canceled: false,
        packageId: pkgId,
        sessionNumber: sessionNum
      };
      const conflicts = detectOverlapForTask(tObj, null);
      if (conflicts.length > 0) {
        alert(`Conflito de horário na Sessão ${sessionNum}/4 (${formatDateBR(sessionDT)} às ${toTimeLabel(sessionDT)}). Escolha outro horário inicial.`);
        return;
      }
      plannedTasks.push(tObj);
    }

    btnAddPackage.disabled = true;
    btnAddPackage.textContent = 'Criando 4 sessões...';

    const pkgDbRow = {
      id: pkgId,
      client_id: clientId,
      proc_id: procId,
      total_price: totalPrice,
      start_iso: firstDT.toISOString(),
      canceled: false
    };
    const { error: pkgErr } = await db.insert('packages', pkgDbRow);
    if (pkgErr) {
      btnAddPackage.disabled = false;
      btnAddPackage.textContent = 'Criar Pacote (4 Sessões)';
      alert('Erro ao criar pacote: ' + pkgErr.message);
      return;
    }

    const tasksDbRows = plannedTasks.map(t => ({
      id: t.id,
      client_id: t.clientId,
      proc_id: t.procId,
      start_iso: t.startISO,
      duration_min: t.durationMin,
      price: t.price,
      done: false,
      canceled: false,
      cancel_reason: '',
      package_id: t.packageId,
      session_number: t.sessionNumber
    }));
    const { error: tasksErr } = await db.insert('tasks', tasksDbRows);

    btnAddPackage.disabled = false;
    btnAddPackage.textContent = 'Criar Pacote (4 Sessões)';

    if (tasksErr) {
      // desfaz o pacote para não deixar registro órfão
      await db.remove('packages', pkgId);
      alert('Erro ao gerar as 4 sessões: ' + tasksErr.message);
      return;
    }

    cachePackages[pkgId] = {
      id: pkgId,
      clientId,
      procId,
      totalPrice,
      startISO: firstDT.toISOString(),
      canceled: false,
      cancelReason: ''
    };
    plannedTasks.forEach(t => {
      const k = formatDateKey(new Date(t.startISO));
      if (!Array.isArray(cacheTasks[k])) cacheTasks[k] = [];
      cacheTasks[k].push(t);
    });

    if (MAILER_WORKER_URL) {
      fetch(MAILER_WORKER_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event_type: 'PACKAGE_CREATED', package_id: pkgId })
      }).catch(err => console.warn('Aviso e-mail pacote:', err));
    }

    pkgClient.value = '';
    pkgProcedure.value = '';
    pkgTotalPrice.value = '';
    pkgStart.value = '';
    refreshPackagesTable();
    renderCalendar();
    renderTasksForSelectedDay();
    renderDayTableIfOpen();
    alert('Pacote criado com sucesso! As 4 sessões semanais foram adicionadas na agenda.');
  });
}

/* --- CALENDÁRIO --- */
function renderCalendar() {
  if (!monthLabel || !daysGrid) return;
  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();
  const labelStr = currentDate.toLocaleDateString(locale, { month: 'long', year: 'numeric' });
  monthLabel.textContent = labelStr.charAt(0).toUpperCase() + labelStr.slice(1);
  daysGrid.innerHTML = '';

  const firstDay = new Date(year, month, 1);
  const startWeekday = firstDay.getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const prevMonthDays = new Date(year, month, 0).getDate();
  const tasks = loadTasks();
  const today = new Date();

  for (let i = 0; i < startWeekday; i++) {
    const cell = document.createElement('div');
    cell.className = 'day other-month';
    cell.textContent = String(prevMonthDays - startWeekday + i + 1);
    daysGrid.appendChild(cell);
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const cellDate = new Date(year, month, d);
    const key = formatDateKey(cellDate);
    const cell = document.createElement('div');
    cell.className = 'day';
    cell.textContent = String(d);
    if (sameDay(cellDate, today)) cell.classList.add('today');
    if (sameDay(cellDate, selectedDate)) cell.classList.add('selected');
    if (Array.isArray(tasks[key]) && tasks[key].length > 0) {
      const dot = document.createElement('span');
      dot.className = 'dot';
      cell.appendChild(dot);
    }
    cell.addEventListener('click', () => {
      selectedDate = cellDate;
      renderCalendar();
      renderTasksForSelectedDay();
      renderDayTableIfOpen();
    });
    daysGrid.appendChild(cell);
  }

  const totalCells = startWeekday + daysInMonth;
  const trailing = (7 - (totalCells % 7)) % 7;
  for (let i = 1; i <= trailing; i++) {
    const cell = document.createElement('div');
    cell.className = 'day other-month';
    cell.textContent = String(i);
    daysGrid.appendChild(cell);
  }

  applyCollapseState();
}

/* --- LISTA DE TAREFAS E MODAIS --- */
function renderTasksForSelectedDay() {
  const tasks = loadTasks();
  const key = formatDateKey(selectedDate);
  const list = Array.isArray(tasks[key]) ? tasks[key] : [];
  const clients = loadClients();
  const procs = loadProcs();

  tasksContainer.innerHTML = '';

  const header = document.createElement('div');
  header.style.fontWeight = '700';
  header.style.margin = '0 12px';
  header.style.color = '#334155';
  header.textContent = selectedDate.toLocaleDateString(locale, { weekday: 'long', day: '2-digit', month: 'long' });
  tasksContainer.appendChild(header);

  if (list.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'Nenhuma tarefa agendada. Toque no + para adicionar um cliente.';
    tasksContainer.appendChild(empty);
    return;
  }

  list.slice().sort((a, b) => new Date(a.startISO) - new Date(b.startISO)).forEach(task => {
    const card = document.createElement('div');
    card.className = 'task-card';
    card.dataset.id = task.id;

    const left = document.createElement('div');
    left.className = 'task-left';

    const stripe = document.createElement('div');
    stripe.className = 'stripe';
    if (task.packageId) stripe.style.background = '#db2777';
    left.appendChild(stripe);

    const info = document.createElement('div');
    info.className = 'task-info';

    const cname = (clients[task.clientId] || {}).name || 'Sem nome';
    const pname = (procs[task.procId] || {}).name || '(procedimento)';

    const title = document.createElement('div');
    title.className = 'task-title';
    title.textContent = `${cname} — ${pname}`;

    if (task.packageId) {
      const pkgBadge = document.createElement('span');
      pkgBadge.className = 'pkg-badge';
      pkgBadge.textContent = `Pacote ${task.sessionNumber || 1}/4`;
      title.appendChild(pkgBadge);
    }

    const priceDisplay = task.packageId
      ? (task.sessionNumber === 1 ? `${formatCurrency(task.price)} (Total Pacote)` : 'Incluso no Pacote')
      : formatCurrency(task.price);

    const meta = document.createElement('div');
    meta.className = 'task-meta';
    meta.textContent = `${toTimeLabel(new Date(task.startISO))} • ${formatDurationLabel(task.durationMin)} • ${priceDisplay}`;

    info.appendChild(title);
    info.appendChild(meta);
    left.appendChild(info);

    const right = document.createElement('div');
    right.style.display = 'flex';
    right.style.gap = '10px';
    right.style.alignItems = 'center';

    const doneBtn = document.createElement('button');
    doneBtn.className = 'icon-btn';
    doneBtn.title = 'Marcar realizado';
    doneBtn.innerHTML = task.done ? '✓' : '○';
    doneBtn.style.color = task.done ? '#22c55e' : 'var(--muted)';
    doneBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleDone(task); });

    const editBtn = document.createElement('button');
    editBtn.className = 'icon-btn';
    editBtn.title = 'Editar';
    editBtn.innerHTML = '✎';
    editBtn.addEventListener('click', (e) => { e.stopPropagation(); openModalForEdit(task); });

    const delBtn = document.createElement('button');
    delBtn.className = 'icon-btn';
    delBtn.title = 'Apagar';
    delBtn.innerHTML = '✕';
    delBtn.addEventListener('click', (e) => { e.stopPropagation(); openDeleteModal(task); });

    right.appendChild(doneBtn);
    right.appendChild(editBtn);
    right.appendChild(delBtn);

    card.appendChild(left);
    card.appendChild(right);
    card.addEventListener('click', () => openModalForEdit(task));
    tasksContainer.appendChild(card);
  });
}

function openModalForCreate(date = selectedDate, timeStr = '') {
  editingTaskMeta = { mode: 'create', dateKey: formatDateKey(date), id: null };
  modalTitle.textContent = 'Nova tarefa';
  selectClient.disabled = false;
  selectProcedure.disabled = false;
  inputPrice.disabled = false;
  selectClient.value = '';
  selectProcedure.value = '';
  inputPrice.value = '';

  let start;
  if (timeStr) {
    const [hh, mm] = timeStr.split(':').map(Number);
    start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hh, mm);
  } else {
    const defaultHour = Math.min(Math.max(date.getHours(), appSettings.startHour), appSettings.endHour - 1);
    start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), defaultHour, 0);
  }
  inputStart.value = toLocalDTInput(start);
  selectDuration.value = '60';
  modalBackdrop.style.display = 'flex';
}

function openModalForEdit(task) {
  if (task.packageId && task.sessionNumber === 1) {
    alert('A Sessão 1/4 de um pacote é bloqueada para edição individual. Você pode editar apenas as sessões 2, 3 e 4, ou cancelar o pacote inteiro na aba Pacotes.');
    return;
  }
  editingTaskMeta = {
    mode: 'edit',
    dateKey: formatDateKey(new Date(task.startISO)),
    id: task.id,
    done: task.done,
    packageId: task.packageId || null,
    sessionNumber: task.sessionNumber || null
  };
  modalTitle.textContent = task.packageId
    ? `Editar Sessão ${task.sessionNumber}/4 do Pacote`
    : 'Editar tarefa';

  selectClient.value = task.clientId || '';
  selectProcedure.value = task.procId || '';
  inputStart.value = toLocalDTInput(new Date(task.startISO));
  selectDuration.value = String(task.durationMin);
  inputPrice.value = Number(task.price).toFixed(2);

  const isSubsequentPkgSession = Boolean(task.packageId && task.sessionNumber > 1);
  selectClient.disabled = isSubsequentPkgSession;
  selectProcedure.disabled = isSubsequentPkgSession;
  inputPrice.disabled = isSubsequentPkgSession;

  modalBackdrop.style.display = 'flex';
}

btnCancel.addEventListener('click', () => { modalBackdrop.style.display = 'none'; editingTaskMeta = null; });

selectProcedure.addEventListener('change', () => {
  const pid = selectProcedure.value;
  if (!pid) return;
  const p = loadProcs()[pid];
  if (p) {
    selectDuration.value = String(p.duration);
    inputPrice.value = Number(p.price).toFixed(2);
  }
});

function isStartAllowed(dt) {
  if (!dt || isNaN(dt.getTime())) return false;
  if (dt.getHours() < appSettings.startHour || dt.getHours() >= appSettings.endHour) return false;
  return true;
}

btnSave.addEventListener('click', async () => {
  const clientId = selectClient.value;
  const procId = selectProcedure.value;
  const startVal = inputStart.value;
  const durationMin = Number(selectDuration.value);
  const price = Number(inputPrice.value) || 0;

  if (!clientId) { alert('Selecione um cliente'); return; }
  if (!procId) { alert('Selecione um procedimento'); return; }
  if (!startVal) { alert('Escolha data/hora de início'); return; }

  const startDT = parseLocalDT(startVal);
  if (!isStartAllowed(startDT)) {
    restNoticeText.textContent = `O expediente configurado é das ${pad(appSettings.startHour)}:00 às ${pad(appSettings.endHour)}:00. Escolha um horário dentro desse período.`;
    restNotice.style.display = 'flex';
    return;
  }

  const isEdit = editingTaskMeta && editingTaskMeta.mode === 'edit';
  const taskId = isEdit ? editingTaskMeta.id : ('t' + Date.now().toString(36));
  const isDone = isEdit ? Boolean(editingTaskMeta.done) : false;
  const pkgId = isEdit ? (editingTaskMeta.packageId || null) : null;
  const sessNum = isEdit ? (editingTaskMeta.sessionNumber || null) : null;

  const newTask = {
    id: taskId,
    clientId,
    procId,
    startISO: startDT.toISOString(),
    durationMin,
    price,
    done: isDone,
    canceled: false,
    cancelReason: '',
    packageId: pkgId,
    sessionNumber: sessNum
  };

  const conflicts = detectOverlapForTask(newTask, editingTaskMeta);
  if (conflicts.length > 0) {
    const msgBuffer = appSettings.bufferMin > 0 ? ` (incluindo ${appSettings.bufferMin} min de intervalo configurado)` : '';
    alert(`Conflito: horário sobreposto${msgBuffer}. Escolha outro horário.`);
    return;
  }

  btnSave.disabled = true;

  const dbRow = {
    id: newTask.id,
    client_id: newTask.clientId,
    proc_id: newTask.procId,
    start_iso: newTask.startISO,
    duration_min: newTask.durationMin,
    price: newTask.price,
    done: newTask.done,
    canceled: false,
    cancel_reason: '',
    package_id: pkgId,
    session_number: sessNum
  };

  const { error } = isEdit
    ? await db.update('tasks', taskId, dbRow)
    : await db.insert('tasks', dbRow);

  btnSave.disabled = false;

  if (error) { alert('Erro ao salvar agendamento: ' + error.message); return; }

  if (!isEdit && MAILER_WORKER_URL) {
    fetch(MAILER_WORKER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_type: 'CREATED', record: dbRow })
    }).catch(err => console.warn('Aviso e-mail:', err));
  }

  const key = formatDateKey(startDT);
  if (!Array.isArray(cacheTasks[key])) cacheTasks[key] = [];

  if (isEdit) {
    const oldKey = editingTaskMeta.dateKey;
    if (oldKey && Array.isArray(cacheTasks[oldKey])) {
      cacheTasks[oldKey] = cacheTasks[oldKey].filter(t => t.id !== taskId);
      if (cacheTasks[oldKey].length === 0) delete cacheTasks[oldKey];
    }
    // garante que o array da nova data ainda existe após possível remoção
    if (!Array.isArray(cacheTasks[key])) cacheTasks[key] = [];
  }

  cacheTasks[key].push(newTask);

  modalBackdrop.style.display = 'none';
  editingTaskMeta = null;
  renderTasksForSelectedDay();
  renderCalendar();
  renderDayTableIfOpen();
});

function detectOverlapForTask(task, editingMeta) {
  const buf = appSettings.bufferMin || 0;
  const start = new Date(task.startISO);
  const end = addMinutes(start, task.durationMin + buf);
  const tasks = loadTasks();

  const keysToCheck = new Set();
  keysToCheck.add(formatDateKey(start));
  const prev = new Date(start); prev.setDate(prev.getDate() - 1); keysToCheck.add(formatDateKey(prev));
  const next = new Date(start); next.setDate(next.getDate() + 1); keysToCheck.add(formatDateKey(next));

  const conflicts = [];
  keysToCheck.forEach(k => {
    (Array.isArray(tasks[k]) ? tasks[k] : []).forEach(t => {
      if (editingMeta && editingMeta.mode === 'edit' && editingMeta.id === t.id) return;
      const s = new Date(t.startISO);
      const e = addMinutes(s, t.durationMin + buf);
      if (start < e && s < end) conflicts.push(t);
    });
  });
  return conflicts;
}

async function toggleDone(task) {
  const key = formatDateKey(new Date(task.startISO));
  const list = Array.isArray(cacheTasks[key]) ? cacheTasks[key] : [];
  const idx = list.findIndex(t => t.id === task.id);
  if (idx >= 0) {
    const newDone = !list[idx].done;
    const { error } = await db.update('tasks', task.id, { done: newDone });
    if (error) { alert('Erro ao atualizar status: ' + error.message); return; }
    list[idx].done = newDone;
    renderTasksForSelectedDay();
    renderDayTableIfOpen();
    renderCalendar();
  }
}

function openDeleteModal(task) {
  if (task.packageId) {
    alert(`Esta sessão (${task.sessionNumber}/4) faz parte de um Pacote. Para cancelar, vá no Menu > Pacotes e cancele o pacote inteiro.`);
    return;
  }
  taskToDelete = task;
  inputCancelReason.value = '';
  deleteBackdrop.style.display = 'flex';
}

function closeDeleteModal() { deleteBackdrop.style.display = 'none'; taskToDelete = null; }

btnConfirmDelete.addEventListener('click', async () => {
  if (!taskToDelete) return;
  const reason = inputCancelReason.value.trim() || 'Sem motivo';
  const canceledAt = new Date().toISOString();

  btnConfirmDelete.disabled = true;
  const { error } = await db.update('tasks', taskToDelete.id, {
    canceled: true,
    cancel_reason: reason,
    canceled_at: canceledAt
  });
  btnConfirmDelete.disabled = false;

  if (error) { alert('Erro ao cancelar: ' + error.message); return; }

  const key = formatDateKey(new Date(taskToDelete.startISO));
  const list = Array.isArray(cacheTasks[key]) ? cacheTasks[key] : [];
  const idx = list.findIndex(t => t.id === taskToDelete.id);
  if (idx >= 0) {
    list.splice(idx, 1);
    if (list.length === 0) delete cacheTasks[key];
  }

  closeDeleteModal();
  renderTasksForSelectedDay();
  renderDayTableIfOpen();
  renderCalendar();
});

// Botão de cancelar do modal de exclusão (se existir no HTML)
const btnCancelDelete = document.getElementById('btnCancelDelete');
if (btnCancelDelete) btnCancelDelete.addEventListener('click', closeDeleteModal);

noticeClose.addEventListener('click', () => { restNotice.style.display = 'none'; });

/* --- TIMELINE DIÁRIA --- */
function renderDayTableForSelected() {
  const startH = appSettings.startHour;
  const endH = appSettings.endHour;

  tableDayLabel.textContent = selectedDate.toLocaleDateString(locale, { weekday: 'long', day: '2-digit', month: 'long' });

  const totalMinutes = (endH - startH) * 60;
  const heightPx = totalMinutes * PIXELS_PER_MIN;

  timelineLabels.innerHTML = '';
  for (let h = startH; h <= endH; h++) {
    const lab = document.createElement('div');
    lab.className = 'label';
    lab.style.height = `${60 * PIXELS_PER_MIN}px`;
    lab.textContent = `${pad(h)}:00`;
    timelineLabels.appendChild(lab);
  }

  timelineGrid.innerHTML = '';
  timelineGrid.style.height = `${heightPx}px`;
  timelineGrid.style.position = 'relative';

  for (let h = startH; h <= endH; h++) {
    const minutes = (h - startH) * 60;
    const y = minutes * PIXELS_PER_MIN;
    const line = document.createElement('div');
    line.className = 'hour-line';
    line.style.top = `${y}px`;
    timelineGrid.appendChild(line);
  }

  const tasks = loadTasks();
  const key = formatDateKey(selectedDate);
  const list = (Array.isArray(tasks[key]) ? tasks[key] : []).slice().sort((a, b) => new Date(a.startISO) - new Date(b.startISO));
  const clients = loadClients();
  const procs = loadProcs();

  const extraMarkers = new Set();
  list.forEach(t => {
    const s = new Date(t.startISO);
    const e = addMinutes(s, t.durationMin);
    if (s.getMinutes() !== 0) extraMarkers.add(s.getTime());
    if (e.getDate() === s.getDate() && e.getMinutes() !== 0) extraMarkers.add(e.getTime());
  });

  Array.from(extraMarkers).sort((a, b) => a - b).forEach(ms => {
    const dt = new Date(Number(ms));
    const minutesFromStart = (dt.getHours() * 60 + dt.getMinutes()) - startH * 60;
    if (minutesFromStart >= 0 && minutesFromStart <= (endH - startH) * 60) {
      const marker = document.createElement('div');
      marker.className = 'marker-line';
      marker.style.top = `${minutesFromStart * PIXELS_PER_MIN}px`;
      timelineGrid.appendChild(marker);
    }
  });

  list.forEach(t => {
    const s = new Date(t.startISO);
    const top = ((s.getHours() * 60 + s.getMinutes()) - startH * 60) * PIXELS_PER_MIN;
    const height = Math.max(46, t.durationMin * PIXELS_PER_MIN);
    const block = document.createElement('div');
    block.className = 'task-block-abs task-gradient';
    block.style.top = `${top}px`;
    block.style.height = `${height}px`;
    block.style.zIndex = 20;

    const cname = (clients[t.clientId] || {}).name || 'Sem nome';
    const pname = (procs[t.procId] || {}).name || '(procedimento)';
    const pkgBadge = t.packageId ? ` <span class="pkg-badge">Pacote ${t.sessionNumber}/4</span>` : '';
    const priceTxt = t.packageId ? (t.sessionNumber === 1 ? formatCurrency(t.price) : 'Pacote') : formatCurrency(t.price);

    block.innerHTML = `<div style="flex:1"><div class="title">${esc(cname)} — ${esc(pname)}${pkgBadge}</div><div class="meta">${toTimeLabel(new Date(t.startISO))} • ${formatDurationLabel(t.durationMin)} • ${priceTxt}</div></div> <div class="controls"><button class="btn ghost" data-action="edit" data-id="${esc(t.id)}" title="Editar">✎</button><button class="btn ghost" data-action="del" data-id="${esc(t.id)}" title="Excluir">✕</button></div>`;
    timelineGrid.appendChild(block);

    block.querySelectorAll('button[data-action]').forEach(btn => {
      btn.addEventListener('click', ev => {
        ev.stopPropagation();
        const action = btn.dataset.action, id = btn.dataset.id;
        if (action === 'edit') { const found = list.find(x => x.id === id); if (found) openModalForEdit(found); }
        if (action === 'del') { const found = list.find(x => x.id === id); if (found) openDeleteModal(found); }
      });
    });
  });

  const clickLayer = document.createElement('div');
  clickLayer.className = 'slot-click';
  clickLayer.addEventListener('click', ev => {
    const rect = timelineGrid.getBoundingClientRect();
    const y = ev.clientY - rect.top;
    let minsFromStart = Math.round(y / PIXELS_PER_MIN);
    minsFromStart = Math.max(0, Math.min(minsFromStart, (endH - startH) * 60));
    minsFromStart = Math.round(minsFromStart / 15) * 15;
    const hh = Math.floor(minsFromStart / 60) + startH;
    const mm = minsFromStart % 60;
    if (hh >= endH) {
      restNoticeText.textContent = `O expediente encerra às ${pad(endH)}:00.`;
      restNotice.style.display = 'flex';
      return;
    }
    openModalForCreate(selectedDate, `${pad(hh)}:${pad(mm)}`);
  });
  timelineGrid.appendChild(clickLayer);
}

function renderDayTableIfOpen() { if (tableView.style.display !== 'none') renderDayTableForSelected(); }

/* --- NAVEGAÇÃO E INICIALIZAÇÃO --- */
function switchBottomTab(tab) {
  document.getElementById('nav-table').classList.remove('active');
  document.getElementById('nav-calendar').classList.remove('active');
  document.getElementById('nav-me').classList.remove('active');
  calendarCard.style.display = 'none';
  tasksContainer.style.display = 'none';
  tableView.style.display = 'none';
  meView.style.display = 'none';
  fab.style.display = 'flex';

  if (tab === 'table') {
    document.getElementById('nav-table').classList.add('active');
    tableView.style.display = '';
    renderDayTableForSelected();
  } else if (tab === 'me') {
    document.getElementById('nav-me').classList.add('active');
    meView.style.display = '';
    fab.style.display = 'none';
    renderMeView();
  } else {
    document.getElementById('nav-calendar').classList.add('active');
    calendarCard.style.display = '';
    tasksContainer.style.display = '';
    renderTasksForSelectedDay();
  }
}

document.getElementById('nav-table').addEventListener('click', () => switchBottomTab('table'));
document.getElementById('nav-calendar').addEventListener('click', () => switchBottomTab('calendar'));
document.getElementById('nav-me').addEventListener('click', () => switchBottomTab('me'));
document.getElementById('nav-prev').addEventListener('click', () => { currentDate = new Date(currentDate.getFullYear(), currentDate.getMonth() - 1, 1); renderCalendar(); });
document.getElementById('nav-next').addEventListener('click', () => { currentDate = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 1); renderCalendar(); });
btnCollapse.addEventListener('click', () => { collapsed = !collapsed; applyCollapseState(); });
btnHamburger.addEventListener('click', () => { drawer.classList.add('open'); drawerBackdrop.style.display = 'block'; });
drawerBackdrop.addEventListener('click', () => { drawer.classList.remove('open'); drawerBackdrop.style.display = 'none'; });

fab.addEventListener('click', () => {
  const now = new Date();
  if (sameDay(selectedDate, now)) {
    openModalForCreate(selectedDate, `${pad(now.getHours())}:${pad(Math.floor(now.getMinutes() / 15) * 15)}`);
  } else {
    openModalForCreate(selectedDate, '');
  }
});

tablePrevDay.addEventListener('click', () => {
  selectedDate = addDays(selectedDate, -1);
  renderDayTableForSelected();
  currentDate = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1);
  renderCalendar();
  renderTasksForSelectedDay();
});

tableNextDay.addEventListener('click', () => {
  selectedDate = addDays(selectedDate, 1);
  renderDayTableForSelected();
  currentDate = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1);
  renderCalendar();
  renderTasksForSelectedDay();
});

function closeDrawer() {
  drawer.classList.remove('open');
  drawerBackdrop.style.display = 'none';
}

drawerClientsBtn.addEventListener('click', () => {
  closeDrawer();
  clientsView.style.display = ''; procsView.style.display = 'none'; if (packagesView) packagesView.style.display = 'none';
  drawerContent.style.display = ''; drawerContentBackdrop.style.display = 'block';
  refreshClientsTable(); refreshClientOptions();
});

drawerProcsBtn.addEventListener('click', () => {
  closeDrawer();
  procsView.style.display = ''; clientsView.style.display = 'none'; if (packagesView) packagesView.style.display = 'none';
  drawerContent.style.display = ''; drawerContentBackdrop.style.display = 'block';
  refreshProcsTable(); refreshProcedureOptions();
});

if (drawerPackagesBtn) {
  drawerPackagesBtn.addEventListener('click', () => {
    closeDrawer();
    if (packagesView) packagesView.style.display = '';
    clientsView.style.display = 'none'; procsView.style.display = 'none';
    drawerContent.style.display = ''; drawerContentBackdrop.style.display = 'block';
    refreshClientOptions(); refreshProcedureOptions(); refreshPackagesTable();
  });
}

drawerReportBtn.addEventListener('click', () => { window.location.href = 'tabela.html'; });
drawerSettingsBtn.addEventListener('click', openSettingsModal);
drawerContentBackdrop.addEventListener('click', () => { drawerContent.style.display = 'none'; drawerContentBackdrop.style.display = 'none'; });

function applyCollapseState() {
  const wrapper = daysGrid;
  const all = Array.from(wrapper.children);
  all.forEach(el => el.style.display = '');
  if (!collapsed) { calendarCard.classList.remove('collapsed'); return; }
  const first = startOfMonth(currentDate);
  const startWeekday = first.getDay();
  const dayIndex = (selectedDate.getMonth() === currentDate.getMonth() && selectedDate.getFullYear() === currentDate.getFullYear()) ? (startWeekday + selectedDate.getDate() - 1) : null;
  if (dayIndex === null) { calendarCard.classList.add('collapsed'); all.forEach((el, idx) => { if (idx >= 7) el.style.display = 'none'; }); return; }
  const weekIndex = Math.floor(dayIndex / 7);
  all.forEach((el, idx) => { const row = Math.floor(idx / 7); el.style.display = (row === weekIndex) ? '' : 'none'; });
  calendarCard.classList.add('collapsed');
}

async function startApp() {
  const syncOk = await syncAllFromSupabase();
  if (syncOk) await seedIfEmpty(); // só cria padrões se a leitura funcionou (evita duplicar)
  refreshClientOptions(); refreshProcedureOptions(); refreshClientsTable(); refreshProcsTable(); refreshPackagesTable();
  selectedDate = new Date(); currentDate = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1);
  renderCalendar(); renderTasksForSelectedDay(); renderDayTableIfOpen();
}

async function init() {
  const token = await auth.getValidToken();
  if (token) {
    loginOverlay.style.display = 'none';
    appContainer.style.display = 'flex';
    await startApp();
  } else {
    loginOverlay.style.display = 'flex';
    appContainer.style.display = 'none';
  }
}
init();