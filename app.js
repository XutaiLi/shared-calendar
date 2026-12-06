import { productionApi } from './config.js';

const ui = window.calendarTemplate;
const $ = id => document.getElementById(id);
const local = ['localhost', '127.0.0.1'].includes(location.hostname);
const server = (local ? location.origin : productionApi).replace(/\/$/, '');
const sessionKey = 'shared-calendar-session';
const periodLabels = { timed: '定时', 'all-day': '全天', morning: '上午', afternoon: '下午', evening: '晚上', unspecified: '时段未定' };
const repeatLabels = { none: '无', daily: '每天', weekdays: '工作日', weekly: '每周', biweekly: '隔周', monthly: '每月' };
const keyFor = (labels, label) => Object.keys(labels).find(key => labels[key] === label);
const extraFields = ['suggestedV6', 'mentorId', 'mentorStatus', 'taskId', 'mode', 'slotRef', 'recordDay', 'journal', 'done', 'confirmed', 'booked', 'status'];
let token = '';
try { token = sessionStorage.getItem(sessionKey) || ''; } catch { /* Sign-in still works for this tab. */ }
let account = '';
let dashboard = null;
let baseline = new Map();
let waiting = null;
let uploading = false;
let refreshing = false;
let notice = '';
let conflict = false;

function setToken(value) {
  token = value;
  try {
    if (value) sessionStorage.setItem(sessionKey, value);
    else sessionStorage.removeItem(sessionKey);
  } catch { /* Keep the current tab usable. */ }
}

async function api(path, method = 'GET', body, credential = token) {
  if (!server) throw new Error('网站尚未连接共享服务。');
  let response;
  try {
    response = await fetch(`${server}/api/${path}`, {
      method,
      headers: { ...(credential && { Authorization: `Bearer ${credential}` }), ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
  } catch { throw new Error('暂时无法连接共享服务，请稍后重试。'); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || '共享服务暂时不可用。'), { status: response.status });
  return data;
}

function fromRow(row) {
  const display = JSON.parse(row.display || '{}');
  const period = periodLabels[row.period] || (row.all_day ? '全天' : '定时');
  const event = {
    id: display.localId || row.id, owner: row.owner, creator: row.created_by, cat: display.category || 'other',
    title: row.title, start: row.start_date, endDate: row.end_date, period,
    at: period === '定时' ? row.start_time : '', end: period === '定时' && (row.start_time !== row.end_time || row.start_date !== row.end_date) ? row.end_time : '',
    repeat: repeatLabels[row.repeat_rule] || '无', until: row.repeat_until || '', except: JSON.parse(row.repeat_except || '[]'),
    note: row.notes, done: [], showCalendar: display.showCalendar !== false,
  };
  if (display.tone) event.color = display.tone;
  for (const key of extraFields) if (Object.hasOwn(display.extra ?? {}, key)) event[key] = display.extra[key];
  return event;
}

function toBody(event) {
  const extra = {};
  for (const key of extraFields) if (Object.hasOwn(event, key)) extra[key] = event[key];
  return {
    title: event.title, owner: event.owner || account, startDate: event.start, endDate: event.endDate,
    startTime: event.at, endTime: event.end || event.at, period: keyFor(periodLabels, event.period),
    repeat: keyFor(repeatLabels, event.repeat), repeatUntil: event.until || '', repeatExcept: event.except || [], notes: event.note || '',
    display: { localId: event.id, category: event.cat, tone: event.color || '', showCalendar: event.showCalendar !== false, extra },
  };
}

function current() {
  return Array.from(baseline.values(), item => structuredClone(item.event));
}

function readShared(rows, open = false) {
  baseline = new Map(rows.map(row => {
    const event = fromRow(row);
    return [event.id, { id: row.id, version: row.version, event, snapshot: JSON.stringify(toBody(event)) }];
  }));
  if (open) ui.open(account, current());
  else ui.update(current());
}

function ensureWritable() {
  if (uploading || waiting) throw new Error('请先完成当前日程同步。');
}

function showLogin(message = '') {
  if (account) ui.clear();
  account = '';
  dashboard = null;
  setToken('');
  baseline.clear();
  waiting = null;
  notice = '';
  conflict = false;
  $('sharedWorkspace').hidden = true;
  $('sharedLogin').hidden = false;
  $('sharedLoginError').textContent = message;
  $('sharedAccount').textContent = '';
}

async function loadCalendar() {
  const data = await api('events');
  dashboard = data.user === 'taitaitai' ? (await api('dashboard')).settings : null;
  account = data.user;
  $('sharedLogin').hidden = true;
  $('sharedWorkspace').hidden = false;
  const label = $('sharedAccount');
  const mark = document.createElement('i');
  mark.className = `ownerMark owner-${account}`;
  label.replaceChildren(mark, document.createTextNode(account));
  label.hidden = $('sharedLogout').hidden = false;
  readShared(data.events, true);
}

async function upload() {
  if (!waiting || uploading || !account) return;
  uploading = true;
  notice = '';
  ui.status();
  try {
    const data = await api('event-changes', 'POST', waiting);
    waiting = null;
    readShared(data.events);
  } catch (error) {
    if (error.status === 401) { showLogin('请重新登录后继续。'); return; }
    conflict = [400, 409].includes(error.status);
    notice = error.message;
  } finally {
    uploading = false;
    if (account) ui.status();
  }
}

function save(events) {
  if (!account || waiting || uploading) return;
  const seen = new Set();
  const changes = [];
  for (const event of events) {
    const old = baseline.get(event.id);
    seen.add(event.id);
    const body = toBody(event);
    if (old?.snapshot === JSON.stringify(body)) continue;
    changes.push({ id: old?.id || crypto.randomUUID(), version: old?.version ?? 0, event: body });
  }
  for (const [id, old] of baseline) {
    if (!seen.has(id)) changes.push({ id: old.id, version: old.version, event: null });
  }
  if (changes.length) {
    waiting = { requestId: crypto.randomUUID(), changes };
    void upload();
  }
}

async function refresh(force = false) {
  if (!account || refreshing || uploading || (!force && (waiting || ui.editInProgress()))) return;
  refreshing = true;
  const credential = token;
  try {
    const data = await api('events');
    if (credential !== token || uploading || (!force && (waiting || ui.editInProgress()))) return;
    const versions = new Map(Array.from(baseline.values(), item => [item.id, item.version]));
    const changed = data.events.length !== versions.size || data.events.some(row => versions.get(row.id) !== row.version);
    waiting = null;
    conflict = false;
    notice = '';
    if (force || changed) readShared(data.events);
    else ui.status();
  } catch (error) {
    if (credential !== token) return;
    if (error.status === 401) showLogin('请重新登录。');
    else { notice = error.message; ui.status(); }
  } finally { refreshing = false; }
}

window.sharedCalendar = {
  account: () => account, current, save, ensureWritable,
  dashboard: () => dashboard,
  async saveDashboard(settings) {
    const credential = token;
    const data = await api('dashboard', 'PUT', settings, credential);
    if (token === credential) dashboard = data.settings;
  },
  state: () => account ? { label: uploading ? '正在同步日程' : notice ? '日程同步未完成' : '日程已同步', error: notice, conflict } : null,
  retry: () => waiting ? upload() : refresh(true), reload: () => refresh(true),
  mergeImport(existing, imported) {
    const ids = new Set(existing.map(event => event.id));
    return existing.concat(imported.filter(event => !ids.has(event.id)).map(event => ({ ...event, owner: account, creator: account })));
  },
};

const loginForm = $('sharedLoginForm');
const loginButton = loginForm.querySelector('button[type=submit]');
loginForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (loginButton.disabled) return;
  loginButton.disabled = true;
  $('sharedLoginError').textContent = '';
  try {
    const session = await api('login', 'POST', Object.fromEntries(new FormData(loginForm)), '');
    setToken(session.token);
    await loadCalendar();
  } catch (error) { showLogin(error.message); }
  finally { loginForm.elements.pin.value = ''; loginButton.disabled = false; }
});

$('sharedLogout').addEventListener('click', async () => {
  if (waiting || uploading) { ui.notify('请先完成当前日程同步。'); return; }
  const credential = token;
  showLogin();
  try { await api('logout', 'POST', undefined, credential); } catch { /* The local session is cleared. */ }
  if (!local) location.reload();
});

if (token) {
  loginButton.disabled = true;
  void loadCalendar().catch(error => showLogin(error.message)).finally(() => { loginButton.disabled = false; });
}
setInterval(() => { if (!document.hidden) void refresh(); }, 12500);
document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
