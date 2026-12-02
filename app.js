/* app.js — Manicure v7 (PWA + Auth JWT + Configurações + Aba Eu + E-mail Resend) */

const SUPABASE_URL = 'https://rxvyviobnjhxxgdqrsnj.supabase.co';
const SUPABASE_KEY = 'sb_publishable_mBRRtDwsUCKJl8DLJmz_3g_bnz492DF'; // <-- Cole sua chave sb_publishable_... aqui
const AUTH_STORAGE_KEY = 'ajullya_auth_session_v1';

/* Registro do Service Worker (PWA) */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(err => console.warn('SW:', err));
  });
}

/* Gerenciador de Autenticação e Token JWT */
const auth = {
  getSession() {
    try { return JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY) || 'null'); } catch (e) { return null; }
  },
  saveSession(data) {
    const expiresAt = Date.now() + ((data.expires_in || 3600) - 60) * 1000;
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: expiresAt,
      user: data.user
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
    const data = await res.json();
    if (!res.ok) throw new Error(data.error_description || data.msg || 'Falha no login');
    this.saveSession(data);
    return data;
  },
  async getValidToken() {
    const session = this.getSession();
    if (!session) return null;
    if (Date.now() < session.expires_at) return session.access_token;
    try {
      const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: { 'apikey': SUPABASE_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: session.refresh_token })
      });
      if (!res.ok) { this.logout(); return null; }
      const data = await res.json();
      this.saveSession(data);
      return data.access_token;
    } catch (e) {
      this.logout();
      return null;
    }
  }
};

/* Cliente REST autenticado com Token JWT */
const db = {
  async req(path, method = 'GET', body = null, extraHeaders = {}) {
    const token = await auth.getValidToken();
    if (!token) { auth.logout(); return { data: null, error: { message: 'Sessão expirada' } }; }

    const headers = Object.assign({
      'apikey': SUPABASE_KEY,
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Prefer': 'return=representation'
    }, extraHeaders);

    const opts = { method, headers };
    if (body) opts.body = JSON.stringify(body);
    try {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, opts);
      if (res.status === 401) { auth.logout(); return { data: null, error: { message: 'Não autorizado' } }; }
      if (!res.ok) {
        const errText = await res.text();
        return { data: null, error: { message: errText || res.statusText } };
      }
      const data = await res.json();
      return { data, error: null };
    } catch (e) {
      return { data: null, error: { message: e.message } };
    }
  },
  select(table) { return this.req(`${table}?select=*`, 'GET'); },
  insert(table, row) { return this.req(table, 'POST', row); },
  upsert(table, row) { return this.req(table, 'POST', row, { 'Prefer': 'resolution=merge-duplicates,return=representation' }); },
  update(table, id, fields) { return this.req(`${table}?id=eq.${encodeURIComponent(id)}`, 'PATCH', fields); },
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
let deferredInstallPrompt = null;

function pad(n){ return String(n).padStart(2,'0'); }
function parseLocalDT(v){ return v ? new Date(v) : null; }
function toLocalDTInput(d){ if(!d) return ''; return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function addMinutes(d,m){ return new Date(d.getTime() + m*60000); }
function formatDateKey(d){ return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`; }
function sameDay(a,b){ return a.getFullYear()===b.getFullYear() && a.getMonth()===b.getMonth() && a.getDate()===b.getDate(); }
function formatCurrency(v){ return `R$ ${Number(v||0).toFixed(2)}`; }
function formatDurationLabel(m){ if(m<60) return `${m} min`; const h=Math.floor(m/60), mm=m%60; return mm===0?`${h} h`:`${h} h ${mm} min`; }
function toTimeLabel(d){ return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }

async function syncAllFromSupabase() {
  const [resClients, resProcs, resTasks, resSettings] = await Promise.all([
    db.select('clients'),
    db.select('procedures'),
    db.select('tasks'),
    db.select('settings')
  ]);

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
      canceled: false
    };
    const k = formatDateKey(new Date(t.startISO));
    if (!Array.isArray(cacheTasks[k])) cacheTasks[k] = [];
    cacheTasks[k].push(t);
  });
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

function loadTasks(){ return cacheTasks; }
function loadClients(){ return cacheClients; }
function loadProcs(){ return cacheProcs; }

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
const drawerReportBtn = document.getElementById('drawer-report-btn');
const drawerSettingsBtn = document.getElementById('drawer-settings-btn');
const drawerLogoutBtn = document.getElementById('drawer-logout-btn');

const drawerContentBackdrop = document.getElementById('drawerContentBackdrop');
const drawerContent = document.getElementById('drawerContent');
const clientsView = document.getElementById('clientsView');
const procsView = document.getElementById('procsView');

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

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  moreInstall.style.display = 'flex';
  const meBtnInstall = document.getElementById('meBtnInstall');
  if (meBtnInstall) meBtnInstall.style.display = 'block';
});

async function triggerInstallPWA() {
  if (!deferredInstallPrompt) {
    alert('Para instalar: toque no menu do navegador (Compartilhar no iPhone ou 3 pontinhos no Android) e escolha "Adicionar à Tela Inicial".');
    return;
  }
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  moreInstall.style.display = 'none';
}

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

drawerLogoutBtn.addEventListener('click', () => {
  if (confirm('Deseja sair da conta?')) auth.logout();
});

let currentDate = new Date();
let selectedDate = new Date();
let collapsed = false;
let editingTaskMeta = null;
let taskToDelete = null;

function buildDurationOptions(sel){
  sel.innerHTML = '';
  for(let m=15;m<=12*60;m+=15){
    const opt = document.createElement('option'); opt.value = m; opt.textContent = formatDurationLabel(m); sel.appendChild(opt);
  }
}
buildDurationOptions(selectDuration);
buildDurationOptions(procDuration);

function buildHourOptions(){
  cfgStartHour.innerHTML = '';
  cfgEndHour.innerHTML = '';
  for(let h=5; h<=23; h++){
    const o1 = document.createElement('option'); o1.value = h; o1.textContent = `${pad(h)}:00`; cfgStartHour.appendChild(o1);
    const o2 = document.createElement('option'); o2.value = h; o2.textContent = `${pad(h)}:00`; cfgEndHour.appendChild(o2);
  }
}
buildHourOptions();

function openSettingsModal(){
  drawer.classList.remove('open');
  drawerBackdrop.style.display = 'none';
  cfgStudioName.value = appSettings.studioName;
  cfgStartHour.value = String(appSettings.startHour);
  cfgEndHour.value = String(appSettings.endHour);
  cfgBufferMin.value = String(appSettings.bufferMin);
  settingsBackdrop.style.display = 'flex';
}
btnCancelSettings.addEventListener('click', () => { settingsBackdrop.style.display = 'none'; });

btnSaveSettings.addEventListener('click', async () => {
  const startH = Number(cfgStartHour.value);
  const endH = Number(cfgEndHour.value);
  if (endH <= startH) {
    alert('O horário de encerramento deve ser maior que o de início.');
    return;
  }
  const newSettings = {
    id: 'default',
    studio_name: (cfgStudioName.value || '').trim() || 'Agenda da Ajullya',
    start_hour: startH,
    end_hour: endH,
    buffer_min: Number(cfgBufferMin.value) || 0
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

function renderMeView() {
  const session = auth.getSession();
  document.getElementById('profileUserEmail').textContent = (session && session.user && session.user.email) ? session.user.email : 'Conta conectada';

  const now = new Date();
  const ym = `${now.getFullYear()}-${pad(now.getMonth()+1)}`;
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

  document.getElementById('meMonthTotal').textContent = formatCurrency(monthTotal);
  document.getElementById('meMonthCount').textContent = String(monthCount);
  document.getElementById('meClientsCount').textContent = String(Object.keys(cacheClients).length);
  document.getElementById('meHoursLabel').textContent = `${pad(appSettings.startHour)}:00 - ${pad(appSettings.endHour)}:00`;
}

document.getElementById('meBtnInstall').addEventListener('click', triggerInstallPWA);
document.getElementById('meBtnSettings').addEventListener('click', openSettingsModal);
document.getElementById('meBtnLogout').addEventListener('click', () => {
  if (confirm('Deseja sair da conta?')) auth.logout();
});

btnMore.addEventListener('click', (e) => {
  e.stopPropagation();
  moreMenu.classList.toggle('open');
});
document.addEventListener('click', () => { moreMenu.classList.remove('open'); });

moreToday.addEventListener('click', () => {
  selectedDate = new Date();
  currentDate = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1);
  renderCalendar();
  renderTasksForSelectedDay();
  renderDayTableIfOpen();
});

moreSync.addEventListener('click', async () => {
  await syncAllFromSupabase();
  renderCalendar();
  renderTasksForSelectedDay();
  renderDayTableIfOpen();
  renderMeView();
  alert('Dados sincronizados com o banco!');
});

moreInstall.addEventListener('click', triggerInstallPWA);
moreReport.addEventListener('click', () => { window.location.href = 'tabela.html'; });

async function seedIfEmpty(){
  if(Object.keys(cacheClients).length === 0){
    const c1 = { id:'c1', name:'Maria', phone:'(11)99999-0001', email:'' };
    const { error } = await db.insert('clients', c1);
    if(!error) cacheClients['c1'] = c1;
  }
  if(Object.keys(cacheProcs).length === 0){
    const p1 = { id:'p1', name:'Alongamento em Gel', price:120.00, duration:90 };
    const p2 = { id:'p2', name:'Manicure', price:50.00, duration:60 };
    const { error } = await db.insert('procedures', [p1, p2]);
    if(!error) { cacheProcs['p1'] = p1; cacheProcs['p2'] = p2; }
  }
}

function refreshClientOptions(){
  const clients = loadClients(); selectClient.innerHTML=''; const empty = document.createElement('option'); empty.value=''; empty.textContent='-- selecione cliente --'; selectClient.appendChild(empty);
  Object.values(clients).forEach(c=>{ const o=document.createElement('option'); o.value=c.id; o.textContent = `${c.name}${c.phone? ' ('+c.phone+')':''}`; selectClient.appendChild(o); });
}
function refreshProcedureOptions(){
  const procs = loadProcs(); selectProcedure.innerHTML=''; const empty = document.createElement('option'); empty.value=''; empty.textContent='-- selecione procedimento --'; selectProcedure.appendChild(empty);
  Object.values(procs).forEach(p=>{ const o=document.createElement('option'); o.value=p.id; o.textContent = `${p.name} — ${formatCurrency(p.price)} — ${formatDurationLabel(p.duration)}`; selectProcedure.appendChild(o); });
}
function refreshClientsTable(){
  const clients = loadClients(); clientsTable.innerHTML=''; const list=Object.values(clients);
  if(!list.length){ clientsTable.textContent='Nenhum cliente'; return; }
  const wrap=document.createElement('div'); wrap.style.display='flex'; wrap.style.flexDirection='column'; wrap.style.gap='8px';
  list.forEach(c=>{
    const row=document.createElement('div'); row.style.display='flex'; row.style.justifyContent='space-between'; row.style.alignItems='center'; row.style.padding='8px'; row.style.borderBottom='1px solid #eef2f7';
    row.innerHTML = `<div><strong>${c.name}</strong><div style="color:var(--muted);font-size:12px">${c.phone||''} ${c.email ? '• ' + c.email : ''}</div></div>
    <div style="display:flex;gap:8px"><button class="btn ghost" data-id="${c.id}" data-action="edit-client">Editar</button><button class="btn ghost" data-id="${c.id}" data-action="del-client">Apagar</button></div>`;
    wrap.appendChild(row);
  });
  clientsTable.appendChild(wrap);
  clientsTable.querySelectorAll('button[data-action]').forEach(b=>{
    b.addEventListener('click', async ()=>{
      const id=b.dataset.id, act=b.dataset.action;
      if(act==='del-client'){
        if(confirm('Remover cliente?')){
          await db.remove('clients', id);
          delete cacheClients[id];
          refreshClientOptions(); refreshClientsTable();
        }
      } else {
        const c = cacheClients[id];
        const newName = prompt('Nome', c.name);
        if(newName){
          const newPhone = prompt('Telefone', c.phone || '') ?? c.phone;
          const newEmail = prompt('E-mail', c.email || '') ?? c.email;
          await db.update('clients', id, { name: newName, phone: newPhone, email: newEmail });
          c.name = newName; c.phone = newPhone; c.email = newEmail;
          refreshClientOptions(); refreshClientsTable();
        }
      }
    });
  });
}
function refreshProcsTable(){
  const procs = loadProcs(); procsTable.innerHTML=''; const list=Object.values(procs);
  if(!list.length){ procsTable.textContent='Nenhum procedimento'; return; }
  const wrap=document.createElement('div'); wrap.style.display='flex'; wrap.style.flexDirection='column'; wrap.style.gap='8px';
  list.forEach(p=>{
    const row=document.createElement('div'); row.style.display='flex'; row.style.justifyContent='space-between'; row.style.alignItems='center'; row.style.padding='8px'; row.style.borderBottom='1px solid #eef2f7';
    row.innerHTML = `<div><strong>${p.name}</strong><div style="color:var(--muted);font-size:13px">${formatCurrency(p.price)} — ${formatDurationLabel(p.duration)}</div></div>
    <div style="display:flex;gap:8px"><button class="btn ghost" data-id="${p.id}" data-action="edit-proc">Editar</button><button class="btn ghost" data-id="${p.id}" data-action="del-proc">Apagar</button></div>`;
    wrap.appendChild(row);
  });
  procsTable.appendChild(wrap);
  procsTable.querySelectorAll('button[data-action]').forEach(b=>{
    b.addEventListener('click', async ()=>{
      const id=b.dataset.id, act=b.dataset.action;
      if(act==='del-proc'){
        if(confirm('Remover procedimento?')){
          await db.remove('procedures', id);
          delete cacheProcs[id];
          refreshProcedureOptions(); refreshProcsTable();
        }
      } else {
        const p = cacheProcs[id];
        const newName = prompt('Nome', p.name);
        if(newName){
          const newPrice = Number(prompt('Preço', p.price) || p.price);
          const newDur = Number(prompt('Duração em minutos', p.duration) || p.duration);
          await db.update('procedures', id, { name: newName, price: newPrice, duration: newDur });
          p.name = newName; p.price = newPrice; p.duration = newDur;
          refreshProcedureOptions(); refreshProcsTable();
        }
      }
    });
  });
}

btnAddClient.addEventListener('click', async ()=>{
  const name=(clientName.value||'').trim(); if(!name){ alert('Nome obrigatório'); return; }
  const phone=(clientPhone.value||'').trim();
  const email=clientEmail ? (clientEmail.value||'').trim() : '';
  const id='c'+Date.now().toString(36);
  const newClient = { id, name, phone, email };
  btnAddClient.disabled = true;
  const { error } = await db.insert('clients', newClient);
  btnAddClient.disabled = false;
  if(error){ alert('Erro ao salvar cliente: ' + error.message); return; }
  cacheClients[id] = newClient;
  clientName.value=''; clientPhone.value=''; if(clientEmail) clientEmail.value='';
  refreshClientOptions(); refreshClientsTable();
});

btnAddProc.addEventListener('click', async ()=>{
  const name=(procName.value||'').trim(); if(!name){ alert('Nome obrigatório'); return; }
  const price = Number(procPrice.value)||0;
  const duration = Number(procDuration.value)||60;
  const id='p'+Date.now().toString(36);
  const newProc = { id, name, price, duration };
  btnAddProc.disabled = true;
  const { error } = await db.insert('procedures', newProc);
  btnAddProc.disabled = false;
  if(error){ alert('Erro ao salvar procedimento: ' + error.message); return; }
  cacheProcs[id] = newProc;
  procName.value=''; procPrice.value=''; procDuration.value='60';
  refreshProcedureOptions(); refreshProcsTable();
});

function startOfMonth(d){ return new Date(d.getFullYear(), d.getMonth(), 1); }
function endOfMonth(d){ return new Date(d.getFullYear(), d.getMonth()+1, 0); }

function renderCalendar(){
  daysGrid.innerHTML = '';
  const first = startOfMonth(currentDate);
  const last = endOfMonth(currentDate);
  const startWeekday = first.getDay();
  const totalDays = last.getDate();
  const monthName = currentDate.toLocaleString(locale,{month:'long'});
  monthLabel.textContent = `${monthName.charAt(0).toUpperCase()+monthName.slice(1)} ${currentDate.getFullYear()}`;

  const prevMonthLast = new Date(currentDate.getFullYear(), currentDate.getMonth(), 0).getDate();
  for(let i=startWeekday-1;i>=0;i--){ const d=document.createElement('div'); d.className='day out'; d.textContent=String(prevMonthLast - i); daysGrid.appendChild(d); }

  const tasks = loadTasks();
  for(let day=1; day<=totalDays; day++){
    const dElem=document.createElement('div'); dElem.className='day'; dElem.textContent=String(day);
    const dObj = new Date(currentDate.getFullYear(), currentDate.getMonth(), day);
    dElem.dataset.date = formatDateKey(dObj);
    if(sameDay(dObj, new Date())) dElem.classList.add('today');
    if(sameDay(dObj, selectedDate)) dElem.classList.add('selected');

    const key = formatDateKey(dObj);
    if(Array.isArray(tasks[key]) && tasks[key].length > 0){
      const dot = document.createElement('div'); dot.className='dot'; dElem.appendChild(dot);
    }

    dElem.addEventListener('click', ()=>{ selectedDate = dObj; renderCalendar(); renderTasksForSelectedDay(); renderDayTableIfOpen(); });
    daysGrid.appendChild(dElem);
  }
  const cells = daysGrid.children.length; const remainder = (7 - (cells % 7)) % 7;
  for(let i=1;i<=remainder;i++){ const d=document.createElement('div'); d.className='day out'; d.textContent=String(i); daysGrid.appendChild(d); }
}

function renderTasksForSelectedDay(){
  const tasks = loadTasks(); const key = formatDateKey(selectedDate); const list = Array.isArray(tasks[key]) ? tasks[key] : [];
  const clients = loadClients(); const procs = loadProcs();
  tasksContainer.innerHTML = '';
  const header = document.createElement('div'); header.style.fontWeight='700'; header.style.margin='0 12px'; header.style.color='#334155';
  header.textContent = selectedDate.toLocaleDateString(locale, { weekday:'long', day:'2-digit', month:'long' });
  tasksContainer.appendChild(header);
  if(list.length === 0){ const empty = document.createElement('div'); empty.className='empty'; empty.textContent='Nenhuma tarefa agendada. Toque no + para adicionar um cliente.'; tasksContainer.appendChild(empty); return; }
  list.slice().sort((a,b)=> new Date(a.startISO) - new Date(b.startISO)).forEach(task=>{
    const card = document.createElement('div'); card.className='task-card'; card.dataset.id = task.id;
    const left = document.createElement('div'); left.className='task-left';
    const stripe = document.createElement('div'); stripe.className='stripe'; left.appendChild(stripe);
    const info = document.createElement('div'); info.className='task-info';
    const cname = (clients[task.clientId]||{}).name || 'Sem nome';
    const pname = (procs[task.procId]||{}).name || '(procedimento)';
    const title = document.createElement('div'); title.className='task-title'; title.textContent = `${cname} — ${pname}`;
    const meta = document.createElement('div'); meta.className='task-meta'; meta.textContent = `${toTimeLabel(new Date(task.startISO))} • ${formatDurationLabel(task.durationMin)} • ${formatCurrency(task.price)}`;
    info.appendChild(title); info.appendChild(meta); left.appendChild(info);
    const right = document.createElement('div'); right.style.display='flex'; right.style.gap='10px'; right.style.alignItems='center';
    const doneBtn = document.createElement('button'); doneBtn.className='icon-btn'; doneBtn.title='Marcar realizado'; doneBtn.innerHTML = task.done ? '✓' : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M20 6L9 17l-5-5" stroke="currentColor" stroke-width="2"/></svg>'; doneBtn.style.color = task.done ? '#22c55e' : 'var(--muted)';
    doneBtn.addEventListener('click', (e)=>{ e.stopPropagation(); toggleDone(task); });
    const editBtn = document.createElement('button'); editBtn.className='icon-btn'; editBtn.title='Editar'; editBtn.innerHTML = '✎'; editBtn.addEventListener('click',(e)=>{ e.stopPropagation(); openModalForEdit(task); });
    const delBtn = document.createElement('button'); delBtn.className='icon-btn'; delBtn.title='Apagar'; delBtn.innerHTML = '✕'; delBtn.addEventListener('click',(e)=>{ e.stopPropagation(); openDeleteModal(task); });
    right.appendChild(doneBtn); right.appendChild(editBtn); right.appendChild(delBtn);
    card.appendChild(left); card.appendChild(right);
    card.addEventListener('click', ()=> openModalForEdit(task));
    tasksContainer.appendChild(card);
  });
}

function openModalForCreate(date = selectedDate, timeStr = ''){
  editingTaskMeta = { mode:'create', dateKey: formatDateKey(date), id:null };
  modalTitle.textContent = 'Nova tarefa';
  selectClient.value=''; selectProcedure.value=''; inputPrice.value='';
  let start;
  if(timeStr){
    const [hh,mm] = timeStr.split(':').map(Number);
    start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hh, mm);
  } else {
    const defaultHour = Math.min(Math.max(date.getHours(), appSettings.startHour), appSettings.endHour - 1);
    start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), defaultHour, 0);
  }
  inputStart.value = toLocalDTInput(start);
  selectDuration.value = '60';
  modalBackdrop.style.display = 'flex';
}
function openModalForEdit(task){
  editingTaskMeta = { mode:'edit', dateKey: formatDateKey(new Date(task.startISO)), id: task.id, done: task.done };
  modalTitle.textContent = 'Editar tarefa';
  selectClient.value = task.clientId || '';
  selectProcedure.value = task.procId || '';
  inputStart.value = toLocalDTInput(new Date(task.startISO));
  selectDuration.value = String(task.durationMin);
  inputPrice.value = Number(task.price).toFixed(2);
  modalBackdrop.style.display = 'flex';
}
btnCancel.addEventListener('click', ()=>{ modalBackdrop.style.display='none'; editingTaskMeta=null; });

selectProcedure.addEventListener('change', ()=>{
  const pid = selectProcedure.value; if(!pid) return;
  const p = loadProcs()[pid]; if(p){ selectDuration.value = String(p.duration); inputPrice.value = Number(p.price).toFixed(2); }
});

function isStartAllowed(dt){
  if (dt.getHours() < appSettings.startHour || dt.getHours() >= appSettings.endHour) return false;
  return true;
}

btnSave.addEventListener('click', async ()=>{
  const clientId = selectClient.value; const procId = selectProcedure.value; const startVal = inputStart.value; const durationMin = Number(selectDuration.value); const price = Number(inputPrice.value) || 0;
  if(!clientId){ alert('Selecione um cliente'); return; } if(!procId){ alert('Selecione um procedimento'); return; } if(!startVal){ alert('Escolha data/hora de início'); return; }
  const startDT = parseLocalDT(startVal);
  if(!isStartAllowed(startDT)){
    restNoticeText.textContent = `O expediente configurado é das ${pad(appSettings.startHour)}:00 às ${pad(appSettings.endHour)}:00. Escolha um horário dentro desse período.`;
    restNotice.style.display = 'flex';
    return;
  }

  const isEdit = editingTaskMeta && editingTaskMeta.mode === 'edit';
  const taskId = isEdit ? editingTaskMeta.id : ('t'+Date.now().toString(36));
  const isDone = isEdit ? Boolean(editingTaskMeta.done) : false;

  const newTask = {
    id: taskId,
    clientId, procId, startISO: startDT.toISOString(), durationMin, price, done: isDone, canceled:false, cancelReason:''
  };

  const conflicts = detectOverlapForTask(newTask, editingTaskMeta);
  if(conflicts.length > 0){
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
    cancel_reason: ''
  };

  const { error } = isEdit
    ? await db.update('tasks', taskId, dbRow)
    : await db.insert('tasks', dbRow);

  btnSave.disabled = false;
  if(error){ alert('Erro ao salvar agendamento: ' + error.message); return; }

  // Dispara e-mail automático de confirmação via Supabase Edge Function
  if (!isEdit) {
    auth.getValidToken().then(token => {
      fetch(`${SUPABASE_URL}/functions/v1/notify-email`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ event_type: 'CREATED', record: dbRow })
      }).catch(err => console.warn('Aviso e-mail:', err));
    });
  }

  const key = formatDateKey(startDT);
  if (!Array.isArray(cacheTasks[key])) cacheTasks[key] = [];
  if (isEdit) {
    const oldKey = editingTaskMeta.dateKey;
    if (oldKey && Array.isArray(cacheTasks[oldKey])) {
      cacheTasks[oldKey] = cacheTasks[oldKey].filter(t => t.id !== taskId);
      if (cacheTasks[oldKey].length === 0) delete cacheTasks[oldKey];
    }
  }
  cacheTasks[key].push(newTask);

  modalBackdrop.style.display = 'none';
  editingTaskMeta = null;
  renderTasksForSelectedDay();
  renderCalendar();
  renderDayTableIfOpen();
});

function detectOverlapForTask(task, editingMeta){
  const buf = appSettings.bufferMin || 0;
  const start = new Date(task.startISO);
  const end = addMinutes(start, task.durationMin + buf);
  const tasks = loadTasks();
  const keysToCheck = new Set();
  keysToCheck.add(formatDateKey(start));
  const prev = new Date(start); prev.setDate(prev.getDate()-1); keysToCheck.add(formatDateKey(prev));
  const next = new Date(start); next.setDate(next.getDate()+1); keysToCheck.add(formatDateKey(next));
  const conflicts = [];
  keysToCheck.forEach(k=>{
    (Array.isArray(tasks[k]) ? tasks[k] : []).forEach(t=>{
      if(editingMeta && editingMeta.mode==='edit' && editingMeta.id === t.id) return;
      const s = new Date(t.startISO);
      const e = addMinutes(s, t.durationMin + buf);
      if(start < e && s < end) conflicts.push(t);
    });
  });
  return conflicts;
}

async function toggleDone(task){
  const key = formatDateKey(new Date(task.startISO));
  const list = Array.isArray(cacheTasks[key]) ? cacheTasks[key] : [];
  const idx = list.findIndex(t=>t.id===task.id);
  if(idx>=0){
    const newDone = !list[idx].done;
    const { error } = await db.update('tasks', task.id, { done: newDone });
    if(error){ alert('Erro ao atualizar status: ' + error.message); return; }
    list[idx].done = newDone;
    renderTasksForSelectedDay(); renderDayTableIfOpen(); renderCalendar();
  }
}

function openDeleteModal(task){ taskToDelete = task; inputCancelReason.value=''; deleteBackdrop.style.display='flex'; }
function closeDeleteModal(){ deleteBackdrop.style.display='none'; taskToDelete=null; }
btnConfirmDelete.addEventListener('click', async ()=>{
  if(!taskToDelete) return;
  const reason = inputCancelReason.value.trim() || 'Sem motivo';
  const canceledAt = new Date().toISOString();

  btnConfirmDelete.disabled = true;
  const { error } = await db.update('tasks', taskToDelete.id, {
    canceled: true,
    cancel_reason: reason,
    canceled_at: canceledAt
  });
  btnConfirmDelete.disabled = false;

  if(error){ alert('Erro ao cancelar: ' + error.message); return; }

  const key = formatDateKey(new Date(taskToDelete.startISO));
  const list = Array.isArray(cacheTasks[key]) ? cacheTasks[key] : [];
  const idx = list.findIndex(t=>t.id===taskToDelete.id);
  if(idx>=0){
    list.splice(idx,1);
    if(list.length === 0) delete cacheTasks[key];
  }
  closeDeleteModal(); renderTasksForSelectedDay(); renderDayTableIfOpen(); renderCalendar();
});
noticeClose.addEventListener('click', ()=>{ restNotice.style.display='none'; });

function renderDayTableForSelected(){
  const startH = appSettings.startHour;
  const endH = appSettings.endHour;
  tableDayLabel.textContent = selectedDate.toLocaleDateString(locale, { weekday:'long', day:'2-digit', month:'long' });
  const totalMinutes = (endH - startH) * 60;
  const heightPx = totalMinutes * PIXELS_PER_MIN;

  timelineLabels.innerHTML = '';
  for(let h = startH; h <= endH; h++){
    const lab = document.createElement('div'); lab.className='label'; lab.style.height = `${60 * PIXELS_PER_MIN}px`; lab.textContent = `${pad(h)}:00`;
    timelineLabels.appendChild(lab);
  }

  timelineGrid.innerHTML = ''; timelineGrid.style.height = `${heightPx}px`; timelineGrid.style.position = 'relative';

  for(let h = startH; h <= endH; h++){
    const minutes = (h - startH) * 60;
    const y = minutes * PIXELS_PER_MIN;
    const line = document.createElement('div'); line.className='hour-line'; line.style.top = `${y}px`; timelineGrid.appendChild(line);
  }

  const tasks = loadTasks(); const key = formatDateKey(selectedDate); const list = (Array.isArray(tasks[key]) ? tasks[key] : []).slice().sort((a,b)=> new Date(a.startISO) - new Date(b.startISO));
  const clients = loadClients(); const procs = loadProcs();

  const extraMarkers = new Set();
  list.forEach(t=>{
    const s = new Date(t.startISO); const e = addMinutes(s, t.durationMin);
    if(s.getMinutes() !== 0) extraMarkers.add(s.getTime());
    if(e.getDate() === s.getDate() && e.getMinutes() !== 0) extraMarkers.add(e.getTime());
  });

  Array.from(extraMarkers).sort((a,b)=>a-b).forEach(ms=>{
    const dt = new Date(Number(ms)); const minutesFromStart = (dt.getHours()*60 + dt.getMinutes()) - startH*60;
    if(minutesFromStart >= 0 && minutesFromStart <= (endH - startH)*60){
      const marker = document.createElement('div'); marker.className = 'marker-line'; marker.style.top = `${minutesFromStart * PIXELS_PER_MIN}px`; timelineGrid.appendChild(marker);
    }
  });

  list.forEach(t=>{
    const s = new Date(t.startISO);
    const top = ((s.getHours()*60 + s.getMinutes()) - startH*60) * PIXELS_PER_MIN;
    const height = Math.max(46, t.durationMin * PIXELS_PER_MIN);
    const block = document.createElement('div'); block.className = 'task-block-abs task-gradient';
    block.style.top = `${top}px`; block.style.height = `${height}px`; block.style.zIndex = 20;
    const cname = (clients[t.clientId]||{}).name || 'Sem nome';
    const pname = (procs[t.procId]||{}).name || '(procedimento)';
    block.innerHTML = `<div style="flex:1"><div class="title">${cname} — ${pname}</div><div class="meta">${toTimeLabel(new Date(t.startISO))} • ${formatDurationLabel(t.durationMin)} • ${formatCurrency(t.price)}</div></div>
      <div class="controls"><button class="btn ghost" data-action="edit" data-id="${t.id}" title="Editar">✎</button><button class="btn ghost" data-action="del" data-id="${t.id}" title="Excluir">✕</button></div>`;
    timelineGrid.appendChild(block);

    block.querySelectorAll('button[data-action]').forEach(btn=>{
      btn.addEventListener('click', ev=>{
        ev.stopPropagation();
        const action = btn.dataset.action, id = btn.dataset.id;
        if(action === 'edit'){ const found = list.find(x=>x.id === id); if(found) openModalForEdit(found); }
        if(action === 'del'){ const found = list.find(x=>x.id === id); if(found) openDeleteModal(found); }
      });
    });
  });

  const clickLayer = document.createElement('div'); clickLayer.className = 'slot-click';
  clickLayer.addEventListener('click', ev=>{
    const rect = timelineGrid.getBoundingClientRect(); const y = ev.clientY - rect.top;
    let minsFromStart = Math.round(y / PIXELS_PER_MIN);
    minsFromStart = Math.max(0, Math.min(minsFromStart, (endH - startH)*60));
    minsFromStart = Math.round(minsFromStart / 15) * 15;
    const hh = Math.floor(minsFromStart / 60) + startH; const mm = minsFromStart % 60;
    if(hh >= endH){
      restNoticeText.textContent = `O expediente encerra às ${pad(endH)}:00.`;
      restNotice.style.display='flex';
      return;
    }
    openModalForCreate(selectedDate, `${pad(hh)}:${pad(mm)}`);
  });
  timelineGrid.appendChild(clickLayer);
}

function renderDayTableIfOpen(){ if(tableView.style.display !== 'none') renderDayTableForSelected(); }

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

document.getElementById('nav-prev').addEventListener('click', ()=>{ currentDate = new Date(currentDate.getFullYear(), currentDate.getMonth()-1, 1); renderCalendar(); });
document.getElementById('nav-next').addEventListener('click', ()=>{ currentDate = new Date(currentDate.getFullYear(), currentDate.getMonth()+1, 1); renderCalendar(); });
btnCollapse.addEventListener('click', ()=>{ collapsed = !collapsed; applyCollapseState(); });

btnHamburger.addEventListener('click', ()=>{ drawer.classList.add('open'); drawerBackdrop.style.display='block'; });
drawerBackdrop.addEventListener('click', ()=>{ drawer.classList.remove('open'); drawerBackdrop.style.display='none'; });

fab.addEventListener('click', ()=>{ openModalForCreate(selectedDate, `${pad(selectedDate.getHours())}:${pad(Math.floor(selectedDate.getMinutes()/15)*15)}`); });

tablePrevDay.addEventListener('click', ()=>{ selectedDate.setDate(selectedDate.getDate()-1); renderDayTableForSelected(); currentDate = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1); renderCalendar(); renderTasksForSelectedDay(); });
tableNextDay.addEventListener('click', ()=>{ selectedDate.setDate(selectedDate.getDate()+1); renderDayTableForSelected(); currentDate = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1); renderCalendar(); renderTasksForSelectedDay(); });

drawerClientsBtn.addEventListener('click', ()=>{ clientsView.style.display=''; procsView.style.display='none'; drawerContent.style.display=''; drawerContentBackdrop.style.display='block'; refreshClientsTable(); refreshClientOptions(); });
drawerProcsBtn.addEventListener('click', ()=>{ procsView.style.display=''; clientsView.style.display='none'; drawerContent.style.display=''; drawerContentBackdrop.style.display='block'; refreshProcsTable(); refreshProcedureOptions(); });
drawerReportBtn.addEventListener('click', ()=>{ window.location.href = 'tabela.html'; });
drawerSettingsBtn.addEventListener('click', openSettingsModal);
drawerContentBackdrop.addEventListener('click', ()=>{ drawerContent.style.display='none'; drawerContentBackdrop.style.display='none'; });

function applyCollapseState(){
  const wrapper = daysGrid;
  const all = Array.from(wrapper.children);
  all.forEach(el => el.style.display = '');
  if(!collapsed){ calendarCard.classList.remove('collapsed'); return; }
  const first = startOfMonth(currentDate); const startWeekday = first.getDay();
  const dayIndex = (selectedDate.getMonth() === currentDate.getMonth() && selectedDate.getFullYear() === currentDate.getFullYear()) ? (startWeekday + selectedDate.getDate() - 1) : null;
  if(dayIndex === null){ calendarCard.classList.add('collapsed'); all.forEach((el,idx)=>{ if(idx >= 7) el.style.display='none'; }); return; }
  const weekIndex = Math.floor(dayIndex / 7);
  all.forEach((el, idx)=>{ const row = Math.floor(idx/7); el.style.display = (row===weekIndex)? '' : 'none'; });
  calendarCard.classList.add('collapsed');
}

async function startApp(){
  await syncAllFromSupabase();
  await seedIfEmpty();
  refreshClientOptions(); refreshProcedureOptions(); refreshClientsTable(); refreshProcsTable();
  selectedDate = new Date(); currentDate = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1);
  renderCalendar(); renderTasksForSelectedDay(); renderDayTableIfOpen();
}

async function init(){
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
