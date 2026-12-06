import { productionApi } from './config.js';

const form = document.getElementById('login');
const button = form.querySelector('button');
const status = document.getElementById('loginStatus');
const sessionKey = 'shared-calendar-session';
const api = productionApi.replace(/\/$/, '');

async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(`${api}/api/${path}`, { ...options, signal: AbortSignal.timeout(15000) });
  } catch {
    throw new Error('暂时无法连接共享服务，请稍后再试。');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || '共享服务暂时不可用。');
  return data;
}

async function openWorkspace(token) {
  const { html } = await request('workspace', { headers: { Authorization: `Bearer ${token}` } });
  if (typeof html !== 'string' || !html.trim()) throw new Error('日程页面暂未准备好。');
  sessionStorage.setItem(sessionKey, token);
  document.open();
  document.write(html);
  document.close();
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!api || button.disabled) return;
  button.disabled = true;
  status.textContent = '';
  try {
    const body = Object.fromEntries(new FormData(form));
    body.username = body.username.trim();
    const { token } = await request('login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    await openWorkspace(token);
  } catch (error) {
    status.textContent = error.message;
  } finally {
    form.elements.pin.value = '';
    button.disabled = false;
  }
});

if (!api) {
  status.textContent = '共享服务正在配置，连接后即可登录。';
} else {
  try {
    const existing = sessionStorage.getItem(sessionKey);
    if (existing) await openWorkspace(existing);
  } catch {
    try { sessionStorage.removeItem(sessionKey); } catch { /* The form can explain any session error. */ }
  } finally {
    button.disabled = false;
  }
}
