/* app.js — Manicure (Completo) v4.1 Supabase REST Nativo (Zero Dependências) */

const SUPABASE_URL = 'https://rxvyviobnjhxxgdqrsnj.supabase.co';
const SUPABASE_KEY = 'sb_publishable_mBRRtDwsUCKJl8DLJmz_3g_bnz492DF'; // <-- Cole sua chave sb_publishable_... aqui

/* Cliente leve nativo usando fetch() direto na API REST do Supabase */
const db = {
  async req(path, method = 'GET', body = null) {
    const headers = {
      'apikey': SUPABASE_KEY,
      'Authorization': `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json',
      'Prefer': 'return=representation'
    };
    const opts = { method, headers };
    if (body) opts.body = JSON.stringify(body);
    try {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, opts);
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
  update(table, id, fields) { return this.req(`${table}?id=eq.${encodeURIComponent(id)}`, 'PATCH', fields); },
  remove(table, id) { return this.req(`${table}?id=eq.${encodeURIComponent(id)}`, 'DELETE'); }
};

const locale = 'pt-BR';
const TIMELINE_START_HOUR = 8;
const TIMELINE_END_HOUR = 23;
const PIXELS_PER_MIN = 1;

/* Cache em memória */
let cacheTasks = {};
let cacheCanceled = [];
let cacheClients = {};
let cacheProcs = {};

/* helpers */
function pad(n){ return String(n).padStart(2,'0'); }
function parseLocalDT(v){ return v ? new Date(v) : null; }
function toLocalDTInput(d){ if(!d) return ''; return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function addMinutes(d,m){ return new Date(d.getTime() + m*60000); }
function formatDateKey(d){ return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`; }
function sameDay(a,b){ return a.getFullYear()===b.getFullYear() && a.getMonth()===b.getMonth() && a.getDate()===b.getDate(); }
function formatCurrency(v){ return `R$ ${Number(v||0).toFixed(2)}`; }
function formatDurationLabel(m){ if(m<60) return `${m} min`; const h=Math.floor(m/60), mm=m%60; return mm===0?`${h} h`:`${h} h ${mm} min`; }
function toTimeLabel(d){ return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }

/* Sincronização com Supabase */
async function syncAllFromSupabase() {
  const [resClients, resProcs, resTasks] = await Promise.all([
    db.select('clients'),
    db.select('procedures'),
    db.select('tasks')
  ]);

  if (resClients.error) console.error('Erro clientes:', resClients.error);
  if (resProcs.error) console.error('Erro procedimentos:', resProcs.error);
  if (resTasks.error) console.error('Erro tarefas:', resTasks.error);

  cacheClients = {};
  (resClients.data || []).forEach(c => { cacheClients[c.id] = c; });

  cacheProcs = {};
  (resProcs.data || []).forEach(p => {
    cacheProcs[p.id] = { id: p.id, name: p.name, price: Number(p.price), duration: Number(p.duration) };
  });

  cacheTasks = {};
  cacheCanceled = [];
  (resTasks.data || []).forEach(row => {
    const t = {
      id: row.id,
      clientId: row.client_id,
      procId: row.proc_id,
      startISO: row.start_iso,
      durationMin: Number(row.duration_min),
      price: Number(row.price),
      done: Boolean(row.done),
      canceled: Boolean(row.canceled),
      cancelReason: row.cancel_reason || '',
      canceledAt: row.canceled_at || null
    };
    if (t.canceled) {
      cacheCanceled.push(t);
    } else {
      const k = formatDateKey(new Date(t.startISO));
      if (!cacheTasks[k]) cacheTasks[k] = [];
      cacheTasks[k].push(t);
    }
  });
}

function loadTasks(){ return cacheTasks; }
function loadClients(){ return cacheClients; }
function loadProcs(){ return cacheProcs; }

/* DOM */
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
const fab = document.getElementById('fab');
const btnCollapse = document.getElementById('btn-collapse');

const drawer = document.getElementById('drawer');
const drawerBackdrop = document.getElementById('drawerBackdrop');
const btnHamburger = document.getElementById('btn-hamburger');

const tableView = document.getElementById('tableView');
const tableDayLabel = document.getElementById('tableDayLabel');
const timelineLabels = document.getElementById('timelineLabels');
const timelineGrid = document.getElementById('timelineGrid');

const tablePrevDay = document.getElementById('tablePrevDay');
const tableNextDay = document.getElementById('tableNextDay');

const drawerClientsBtn = document.getElementById('drawer-clients-btn');
const drawerProcsBtn = document.getElementById('drawer-procs-btn');
const drawerReportBtn = document.getElementById('drawer-report-btn');

const drawerContentBackdrop = document.getElementById('drawerContentBackdrop');
const drawerContent = document.getElementById('drawerContent');
const clientsView = document.getElementById('clientsView');
const procsView = document.getElementById('procsView');

const clientName = document.getElementById('clientName');
const clientPhone = document.getElementById('clientPhone');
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

const reportBackdrop = document.getElementById('reportBackdrop');
const reportTotal = document.getElementById('reportTotal');
const reportList = document.getElementById('reportList');
const reportTotalBox = document.getElementById('reportTotalBox');

const rfDay = document.getElementById('rf-day');
const rfWeek = document.getElementById('rf-week');
const rfMonth = document.getElementById('rf-month');
const rfYear = document.getElementById('rf-year');
const rfRange = document.getElementById('rf-range');
const fcDay = document.getElementById('fc-day');
const fcWeek = document.getElementById('fc-week');
const fcMonth = document.getElementById('fc-month');
const fcYear = document.getElementById('fc-year');
const fcRange = document.getElementById('fc-range');

const reportDay = document.getElementById('reportDay');
const reportWeek = document.getElementById('reportWeek');
const monthListEl = document.getElementById('monthList');
const yearListEl = document.getElementById('yearList');
const reportFrom = document.getElementById('reportFrom');
const reportTo = document.getElementById('reportTo');

const restNotice = document.getElementById('restNotice');
const noticeClose = document.getElementById('noticeClose');

/* state */
let currentDate = new Date();
let selectedDate = new Date();
let collapsed = false;
let editingTaskMeta = null;
let taskToDelete = null;

/* durations */
function buildDurationOptions(sel){
  sel.innerHTML = '';
  for(let m=15;m<=12*60;m+=15){
    const opt = document.createElement('option'); opt.value = m; opt.textContent = formatDurationLabel(m); sel.appendChild(opt);
  }
}
buildDurationOptions(selectDuration);
buildDurationOptions(procDuration);

/* seed inicial caso o banco esteja vazio */
async function seedIfEmpty(){
  if(Object.keys(cacheClients).length === 0){
    const c1 = { id:'c1', name:'Maria', phone:'(11)99999-0001' };
    const { error } = await db.insert('clients', c1);
    if(!error) cacheClients['c1'] = c1;
  }
  if(Object.keys(cacheProcs).length === 0){
    const p1 = { id:'p1', name:'Alongamento em Gel', price:120.00, duration:90 };
    const p2 = { id:'p2', name:'Manicure', price:50.00, duration:60 };
    const { error } = await db.insert('procedures', [p1, p2]);
    if(!error) {
      cacheProcs['p1'] = p1;
      cacheProcs['p2'] = p2;
    }
  }
}

/* refresh selects */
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
    row.innerHTML = `<div><strong>${c.name}</strong><div style="color:var(--muted);font-size:13px">${c.phone||''}</div></div>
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
          const newPhone = prompt('Telefone', c.phone) || c.phone;
          await db.update('clients', id, { name: newName, phone: newPhone });
          c.name = newName; c.phone = newPhone;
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

/* add client/proc */
btnAddClient.addEventListener('click', async ()=>{
  const name=(clientName.value||'').trim(); if(!name){ alert('Nome obrigatório'); return; }
  const phone=(clientPhone.value||'').trim();
  const id='c'+Date.now().toString(36);
  const newClient = { id, name, phone };
  btnAddClient.disabled = true;
  const { error } = await db.insert('clients', newClient);
  btnAddClient.disabled = false;
  if(error){ alert('Erro ao salvar cliente: ' + error.message); return; }
  cacheClients[id] = newClient;
  clientName.value=''; clientPhone.value='';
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

/* calendar rendering w/ dots */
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

/* tasks list for selected day */
function renderTasksForSelectedDay(){
  const tasks = loadTasks(); const key = formatDateKey(selectedDate); const list = tasks[key] || [];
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

/* modal open/close */
function openModalForCreate(date = selectedDate, timeStr = ''){
  editingTaskMeta = { mode:'create', dateKey: formatDateKey(date), id:null };
  modalTitle.textContent = 'Nova tarefa';
  selectClient.value=''; selectProcedure.value=''; inputPrice.value='';
  let start;
  if(timeStr){
    const [hh,mm] = timeStr.split(':').map(Number);
    start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hh, mm);
  } else start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), Math.max(date.getHours(), TIMELINE_START_HOUR), 0);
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

/* validation: no start at/after 23:00 */
function isStartAllowed(dt){
  if(dt.getHours() >= TIMELINE_END_HOUR) return false;
  return true;
}

/* save with overlap detection -> Supabase */
btnSave.addEventListener('click', async ()=>{
  const clientId = selectClient.value; const procId = selectProcedure.value; const startVal = inputStart.value; const durationMin = Number(selectDuration.value); const price = Number(inputPrice.value) || 0;
  if(!clientId){ alert('Selecione um cliente'); return; } if(!procId){ alert('Selecione um procedimento'); return; } if(!startVal){ alert('Escolha data/hora de início'); return; }
  const startDT = parseLocalDT(startVal);
  if(!isStartAllowed(startDT)){ restNotice.style.display = 'flex'; return; }

  const isEdit = editingTaskMeta && editingTaskMeta.mode === 'edit';
  const taskId = isEdit ? editingTaskMeta.id : ('t'+Date.now().toString(36));
  const isDone = isEdit ? Boolean(editingTaskMeta.done) : false;

  const newTask = {
    id: taskId,
    clientId, procId, startISO: startDT.toISOString(), durationMin, price, done: isDone, canceled:false, cancelReason:''
  };

  const conflicts = detectOverlapForTask(newTask, editingTaskMeta);
  if(conflicts.length > 0){
    alert('Conflito: horário sobreposto. Escolha outro horário ou edite o outro agendamento.');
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

  const key = formatDateKey(startDT);
  if(!cacheTasks[key]) cacheTasks[key] = [];
  if(isEdit){
    const oldKey = editingTaskMeta.dateKey;
    if(oldKey && cacheTasks[oldKey]){
      cacheTasks[oldKey] = cacheTasks[oldKey].filter(t => t.id !== taskId);
      if(cacheTasks[oldKey].length === 0) delete cacheTasks[oldKey];
    }
  }
  cacheTasks[key].push(newTask);

  modalBackdrop.style.display = 'none'; editingTaskMeta = null;
  renderTasksForSelectedDay(); renderCalendar(); renderDayTableIfOpen();
});

/* overlap detection */
function detectOverlapForTask(task, editingMeta){
  const start = new Date(task.startISO); const end = addMinutes(start, task.durationMin);
  const tasks = loadTasks();
  const keysToCheck = new Set();
  keysToCheck.add(formatDateKey(start));
  const prev = new Date(start); prev.setDate(prev.getDate()-1); keysToCheck.add(formatDateKey(prev));
  const next = new Date(start); next.setDate(next.getDate()+1); keysToCheck.add(formatDateKey(next));
  const conflicts = [];
  keysToCheck.forEach(k=>{
    (Array.isArray(tasks[k]) ? tasks[k] : []).forEach(t=>{
      if(editingMeta && editingMeta.mode==='edit' && editingMeta.id === t.id) return;
      const s = new Date(t.startISO); const e = addMinutes(s, t.durationMin);
      if(start < e && s < end) conflicts.push(t);
    });
  });
  return conflicts;
}

/* toggle done -> Supabase */
async function toggleDone(task){
  const key = formatDateKey(new Date(task.startISO));
  const list = cacheTasks[key] || [];
  const idx = list.findIndex(t=>t.id===task.id);
  if(idx>=0){
    const newDone = !list[idx].done;
    const { error } = await db.update('tasks', task.id, { done: newDone });
    if(error){ alert('Erro ao atualizar status: ' + error.message); return; }
    list[idx].done = newDone;
    renderTasksForSelectedDay(); renderDayTableIfOpen(); renderCalendar();
  }
}

/* delete with reason -> Supabase */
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
  const list = cacheTasks[key] || [];
  const idx = list.findIndex(t=>t.id===taskToDelete.id);
  if(idx>=0){
    const t = list.splice(idx,1)[0];
    t.canceled = true; t.cancelReason = reason; t.canceledAt = canceledAt;
    cacheCanceled.push(t);
    if(list.length === 0) delete cacheTasks[key];
  }
  closeDeleteModal(); renderTasksForSelectedDay(); renderDayTableIfOpen(); renderCalendar();
});
noticeClose.addEventListener('click', ()=>{ restNotice.style.display='none'; });

/* timeline render */
function renderDayTableForSelected(){
  tableDayLabel.textContent = selectedDate.toLocaleDateString(locale, { weekday:'long', day:'2-digit', month:'long' });
  const totalMinutes = (TIMELINE_END_HOUR - TIMELINE_START_HOUR) * 60;
  const heightPx = totalMinutes * PIXELS_PER_MIN;

  timelineLabels.innerHTML = '';
  for(let h = TIMELINE_START_HOUR; h<=TIMELINE_END_HOUR; h++){
    const lab = document.createElement('div'); lab.className='label'; lab.style.height = `${60 * PIXELS_PER_MIN}px`; lab.textContent = `${pad(h)}:00`;
    timelineLabels.appendChild(lab);
  }

  timelineGrid.innerHTML = ''; timelineGrid.style.height = `${heightPx}px`; timelineGrid.style.position = 'relative';

  for(let h = TIMELINE_START_HOUR; h<=TIMELINE_END_HOUR; h++){
    const minutes = (h - TIMELINE_START_HOUR) * 60;
    const y = minutes * PIXELS_PER_MIN;
    const line = document.createElement('div'); line.className='hour-line'; line.style.top = `${y}px`; timelineGrid.appendChild(line);
  }

  const tasks = loadTasks(); const key = formatDateKey(selectedDate); const list = (tasks[key] || []).slice().sort((a,b)=> new Date(a.startISO) - new Date(b.startISO));
  const clients = loadClients(); const procs = loadProcs();

  const extraMarkers = new Set();
  list.forEach(t=>{
    const s = new Date(t.startISO); const e = addMinutes(s, t.durationMin);
    if(s.getMinutes() !== 0) extraMarkers.add(s.getTime());
    if(e.getDate() === s.getDate() && e.getMinutes() !== 0) extraMarkers.add(e.getTime());
  });

  Array.from(extraMarkers).sort((a,b)=>a-b).forEach(ms=>{
    const dt = new Date(Number(ms)); const minutesFromStart = (dt.getHours()*60 + dt.getMinutes()) - TIMELINE_START_HOUR*60;
    if(minutesFromStart >= 0 && minutesFromStart <= (TIMELINE_END_HOUR - TIMELINE_START_HOUR)*60){
      const marker = document.createElement('div'); marker.className = 'marker-line'; marker.style.top = `${minutesFromStart * PIXELS_PER_MIN}px`; timelineGrid.appendChild(marker);
    }
  });

  list.forEach(t=>{
    const s = new Date(t.startISO);
    const top = ((s.getHours()*60 + s.getMinutes()) - TIMELINE_START_HOUR*60) * PIXELS_PER_MIN;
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
    minsFromStart = Math.max(0, Math.min(minsFromStart, (TIMELINE_END_HOUR - TIMELINE_START_HOUR)*60));
    minsFromStart = Math.round(minsFromStart / 15) * 15;
    const hh = Math.floor(minsFromStart / 60) + TIMELINE_START_HOUR; const mm = minsFromStart % 60;
    if(hh >= TIMELINE_END_HOUR){ restNotice.style.display='flex'; return; }
    openModalForCreate(selectedDate, `${pad(hh)}:${pad(mm)}`);
  });
  timelineGrid.appendChild(clickLayer);
}

function renderDayTableIfOpen(){ if(tableView.style.display !== 'none') renderDayTableForSelected(); }

/* UI wiring */
document.getElementById('nav-prev').addEventListener('click', ()=>{ currentDate = new Date(currentDate.getFullYear(), currentDate.getMonth()-1, 1); renderCalendar(); });
document.getElementById('nav-next').addEventListener('click', ()=>{ currentDate = new Date(currentDate.getFullYear(), currentDate.getMonth()+1, 1); renderCalendar(); });
btnCollapse.addEventListener('click', ()=>{ collapsed = !collapsed; applyCollapseState(); });

btnHamburger.addEventListener('click', ()=>{ drawer.classList.add('open'); drawerBackdrop.style.display='block'; });
drawerBackdrop.addEventListener('click', ()=>{ drawer.classList.remove('open'); drawerBackdrop.style.display='none'; });

document.getElementById('nav-table').addEventListener('click', ()=>{ document.querySelector('.calendar-card').style.display='none'; tasksContainer.style.display='none'; tableView.style.display=''; renderDayTableForSelected(); document.getElementById('nav-table').classList.add('active'); document.getElementById('nav-calendar').classList.remove('active'); });
document.getElementById('nav-calendar').addEventListener('click', ()=>{ document.querySelector('.calendar-card').style.display=''; tasksContainer.style.display=''; tableView.style.display='none'; renderTasksForSelectedDay(); document.getElementById('nav-table').classList.remove('active'); document.getElementById('nav-calendar').classList.add('active'); });

fab.addEventListener('click', ()=>{ openModalForCreate(selectedDate, `${pad(selectedDate.getHours())}:${pad(Math.floor(selectedDate.getMinutes()/15)*15)}`); });

tablePrevDay.addEventListener('click', ()=>{ selectedDate.setDate(selectedDate.getDate()-1); renderDayTableForSelected(); currentDate = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1); renderCalendar(); renderTasksForSelectedDay(); });
tableNextDay.addEventListener('click', ()=>{ selectedDate.setDate(selectedDate.getDate()+1); renderDayTableForSelected(); currentDate = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1); renderCalendar(); renderTasksForSelectedDay(); });

drawerClientsBtn.addEventListener('click', ()=>{ clientsView.style.display=''; procsView.style.display='none'; drawerContent.style.display=''; drawerContentBackdrop.style.display='block'; refreshClientsTable(); refreshClientOptions(); });
drawerProcsBtn.addEventListener('click', ()=>{ procsView.style.display=''; clientsView.style.display='none'; drawerContent.style.display=''; drawerContentBackdrop.style.display='block'; refreshProcsTable(); refreshProcedureOptions(); });
drawerReportBtn.addEventListener('click', ()=>{ window.location.href = 'tabela.html'; });
drawerContentBackdrop.addEventListener('click', ()=>{ drawerContent.style.display='none'; drawerContentBackdrop.style.display='none'; });

/* apply collapse */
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

/* Report UI */
const months = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
function populateMonthList(){
  monthListEl.innerHTML = '';
  months.forEach((m,idx)=>{
    const div = document.createElement('div'); div.style.padding='6px'; div.style.cursor='pointer'; div.textContent = m + ' ' + (new Date().getFullYear());
    div.addEventListener('click', ()=>{
      reportMonthSelected = { year: new Date().getFullYear(), month: idx+1 };
      Array.from(monthListEl.children).forEach(c=>c.style.background='transparent');
      div.style.background = 'rgba(95,140,240,0.06)';
    });
    monthListEl.appendChild(div);
  });
}
function populateYearList(){
  yearListEl.innerHTML = '';
  const thisYear = new Date().getFullYear();
  for(let y = thisYear - 5; y <= thisYear + 2; y++){
    const div = document.createElement('div'); div.style.padding='6px'; div.style.cursor='pointer'; div.textContent = String(y);
    div.addEventListener('click', ()=>{ reportYearSelected = Number(div.textContent); Array.from(yearListEl.children).forEach(c=>c.style.background='transparent'); div.style.background='rgba(95,140,240,0.06)'; });
    yearListEl.appendChild(div);
  }
}

let reportMonthSelected = null;
let reportYearSelected = null;

function openReportModal(){
  reportBackdrop.style.display = 'flex';
  rfDay.checked = true; fcDay.style.display='block'; fcWeek.style.display='none'; fcMonth.style.display='none'; fcYear.style.display='none'; fcRange.style.display='none';
  reportList.innerHTML = ''; reportTotal.textContent = 'R$ 0,00'; reportTotalBox.innerHTML = '';
  populateMonthList(); populateYearList(); reportMonthSelected = null; reportYearSelected = null;
}
function closeReportModal(){ reportBackdrop.style.display='none'; }

[rfDay, rfWeek, rfMonth, rfYear, rfRange].forEach(radio=>{
  radio.addEventListener('change', ()=>{
    fcDay.style.display='none'; fcWeek.style.display='none'; fcMonth.style.display='none'; fcYear.style.display='none'; fcRange.style.display='none';
    if(rfDay.checked) fcDay.style.display='block';
    if(rfWeek.checked) fcWeek.style.display='block';
    if(rfMonth.checked) fcMonth.style.display='block';
    if(rfYear.checked) fcYear.style.display='block';
    if(rfRange.checked) fcRange.style.display='block';
  });
});

/* generate report */
function generateReport(){
  const tasks = loadTasks();
  const clients = loadClients();
  const procs = loadProcs();
  let fromDate, toDate;

  if(rfDay.checked){
    if(!reportDay.value){ alert('Escolha um dia'); return; }
    fromDate = new Date(reportDay.value + 'T00:00:00'); toDate = new Date(reportDay.value + 'T00:00:00');
  } else if(rfWeek.checked){
    if(!reportWeek.value){ alert('Escolha uma data'); return; }
    const d = new Date(reportWeek.value + 'T00:00:00');
    const dow = d.getDay();
    const sunday = new Date(d); sunday.setDate(d.getDate() - dow);
    fromDate = new Date(sunday.getFullYear(), sunday.getMonth(), sunday.getDate());
    toDate = new Date(fromDate); toDate.setDate(toDate.getDate() + 6);
  } else if(rfMonth.checked){
    if(!reportMonthSelected){ alert('Escolha um mês na lista'); return; }
    const y = reportMonthSelected.year; const m = reportMonthSelected.month;
    fromDate = new Date(y, m-1, 1); toDate = new Date(y, m, 0);
  } else if(rfYear.checked){
    if(!reportYearSelected){ alert('Escolha um ano na lista'); return; }
    const y = reportYearSelected;
    fromDate = new Date(y,0,1); toDate = new Date(y,11,31);
  } else if(rfRange.checked){
    if(!reportFrom.value || !reportTo.value){ alert('Escolha intervalo'); return; }
    fromDate = new Date(reportFrom.value + 'T00:00:00'); toDate = new Date(reportTo.value + 'T00:00:00');
  } else { alert('Escolha um filtro'); return; }

  const canceledByDate = {};
  cacheCanceled.forEach(t => {
    const k = formatDateKey(new Date(t.startISO));
    if(!canceledByDate[k]) canceledByDate[k] = [];
    canceledByDate[k].push(t);
  });

  const results = []; let total = 0;
  let cur = new Date(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate());
  while(cur <= toDate){
    const k = formatDateKey(cur);
    const dayActive = Array.isArray(tasks[k]) ? tasks[k] : [];
    const dayCanceled = Array.isArray(canceledByDate[k]) ? canceledByDate[k] : [];
    
    [...dayActive, ...dayCanceled].forEach(t=>{
      const clientName = (clients[t.clientId]||{}).name || '';
      const procName = (procs[t.procId]||{}).name || '';
      const item = Object.assign({}, t, { dateKey: k, clientName, procName });
      results.push(item);
      if(t.done && !t.canceled) total += Number(t.price) || 0;
    });
    cur.setDate(cur.getDate() + 1);
  }

  results.sort((a,b)=> new Date(a.startISO) - new Date(b.startISO));

  reportTotal.textContent = `R$ ${Number(total).toFixed(2)}`;
  reportList.innerHTML = ''; reportTotalBox.innerHTML = '';

  if(results.length === 0){ reportList.textContent = 'Nenhum registro para esse período.'; return; }

  const wrap = document.createElement('div'); wrap.className = 'report-list';
  results.forEach(r=>{
    const row = document.createElement('div'); row.className = 'report-item';
    const cell = document.createElement('div'); cell.className = 'report-item-cell ' + (r.canceled ? 'cancelled' : (r.done ? 'done' : ''));
    const left = document.createElement('div'); left.style.flex = '1';
    left.innerHTML = `<div style="font-weight:700">${r.procName} - ${r.clientName}</div><div class="small">${r.dateKey} ${toTimeLabel(new Date(r.startISO))}</div>${r.canceled? `<div class="small">Motivo: ${r.cancelReason || ''}</div>` : ''}`;
    const right = document.createElement('div'); right.style.minWidth='80px'; right.style.textAlign='right'; right.style.fontWeight='800'; right.textContent = (r.done && !r.canceled) ? formatCurrency(r.price) : '-';
    cell.appendChild(left);
    row.appendChild(cell); row.appendChild(right);
    wrap.appendChild(row);
  });
  reportList.appendChild(wrap);

  const sep = document.createElement('div'); sep.style.height='1px'; sep.style.background='#eef2f7'; sep.style.marginTop='8px';
  const totalBox = document.createElement('div'); totalBox.className = 'report-total'; totalBox.textContent = `Total (somente realizados): R$ ${Number(total).toFixed(2)}`;
  reportTotalBox.appendChild(sep); reportTotalBox.appendChild(totalBox);
}

/* init assíncrono */
async function init(){
  await syncAllFromSupabase();
  await seedIfEmpty();
  refreshClientOptions(); refreshProcedureOptions(); refreshClientsTable(); refreshProcsTable();
  selectedDate = new Date(); currentDate = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1);
  renderCalendar(); renderTasksForSelectedDay(); renderDayTableIfOpen();
}
init();

window.__manicure_app_v4 = { loadTasks, loadClients, loadProcs, syncAllFromSupabase, renderCalendar, renderDayTableForSelected };
