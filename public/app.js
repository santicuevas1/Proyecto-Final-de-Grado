// Lumo - cliente web
const $ = (id) => document.getElementById(id);
let token = localStorage.getItem('lumo_token');
let me = null, socket = null, channels = [], contacts = [], current = null, registerMode = false;
let onlineIds = new Set();
const unread = {}; // userId -> nº de mensajes privados sin leer
const typingTimers = {};

async function api(path, method = 'GET', body) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Error'), { status: res.status });
  return data;
}

function avatar(el, user) {
  el.textContent = user.username[0].toUpperCase();
  el.style.background = user.color;
}
function fmtTime(s) {
  const d = new Date(s.replace(' ', 'T') + 'Z');
  return d.toLocaleString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}
function toast(text) {
  const t = $('toast'); t.textContent = text; t.classList.remove('hidden');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.add('hidden'), 3000);
}

// ----- Diálogo propio (sustituye a prompt) -----
let dialogSubmit = null, dialogInput = null;
function openDialog({ title, label, ok, onSubmit, onInput }) {
  $('dialog-title').textContent = title; $('dialog-label').textContent = label; $('dialog-ok').textContent = ok;
  $('dialog-input').value = ''; $('dialog-error').textContent = ''; $('dialog-list').innerHTML = '';
  dialogSubmit = onSubmit; dialogInput = onInput || null;
  $('dialog').classList.remove('hidden'); $('dialog-input').focus();
}
function closeDialog() { $('dialog').classList.add('hidden'); }
$('dialog-cancel').onclick = closeDialog;
$('dialog').onclick = (e) => { if (e.target === $('dialog')) closeDialog(); };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeDialog(); closeSidebar(); } });
$('dialog-form').onsubmit = async (e) => {
  e.preventDefault();
  try { await dialogSubmit($('dialog-input').value.trim()); closeDialog(); }
  catch (err) { $('dialog-error').textContent = err.message; }
};
$('dialog-input').oninput = () => { $('dialog-error').textContent = ''; if (dialogInput) dialogInput($('dialog-input').value.trim()); };

// ----- Autenticación -----
function showAuth() {
  $('app').classList.add('hidden'); $('auth').classList.remove('hidden');
}
function setMode(reg) {
  registerMode = reg;
  $('auth-sub').textContent = reg ? 'Crea tu cuenta' : 'Inicia sesión para entrar al chat';
  $('auth-submit').textContent = reg ? 'Registrarse' : 'Entrar';
  $('auth-toggle-text').textContent = reg ? '¿Ya tienes cuenta?' : '¿No tienes cuenta?';
  $('auth-toggle').textContent = reg ? 'Inicia sesión' : 'Regístrate';
  $('password').autocomplete = reg ? 'new-password' : 'current-password';
  $('auth-error').textContent = '';
}
$('auth-toggle').onclick = (e) => { e.preventDefault(); setMode(!registerMode); };
$('auth-form').onsubmit = async (e) => {
  e.preventDefault();
  try {
    const data = await api(registerMode ? '/api/register' : '/api/login', 'POST',
      { username: $('username').value.trim(), password: $('password').value });
    token = data.token; localStorage.setItem('lumo_token', token);
    $('password').value = '';
    await start(data.user);
  } catch (err) { $('auth-error').textContent = err.message; }
};
$('logout').onclick = async () => {
  try { await api('/api/logout', 'POST'); } catch {}
  localStorage.removeItem('lumo_token'); token = null;
  if (socket) socket.disconnect();
  showAuth();
};

// ----- Barra lateral (en móvil es un panel deslizante) -----
function openSidebar() { $('sidebar').classList.add('open'); $('side-shade').classList.add('open'); $('side-toggle').setAttribute('aria-expanded', true); }
function closeSidebar() { $('sidebar').classList.remove('open'); $('side-shade').classList.remove('open'); $('side-toggle').setAttribute('aria-expanded', false); }
$('side-toggle').onclick = openSidebar;
$('side-shade').onclick = closeSidebar;

// ----- Canales -----
function renderChannels() {
  const ul = $('channels'); ul.innerHTML = '';
  channels.forEach((c) => {
    const li = document.createElement('li'), b = document.createElement('button');
    b.textContent = '# ' + c.name;
    if (current && current.type === 'channel' && c.id === current.id) b.classList.add('active');
    b.onclick = () => selectChannel(c);
    li.append(b); ul.append(li);
  });
}

// ----- Contactos -----
function renderContacts() {
  const ul = $('contacts'); ul.innerHTML = '';
  $('contacts-empty').classList.toggle('hidden', contacts.length > 0);
  contacts.forEach((u) => {
    const li = document.createElement('li'), b = document.createElement('button');
    const wrap = document.createElement('span'); wrap.className = 'av-wrap';
    const av = document.createElement('span'); av.className = 'avatar'; avatar(av, u);
    const dot = document.createElement('span'); dot.className = 'presence' + (onlineIds.has(u.id) ? ' on' : '');
    const name = document.createElement('span'); name.className = 'c-name'; name.textContent = u.username;
    wrap.append(av, dot); b.append(wrap, name);
    if (unread[u.id]) { const n = document.createElement('span'); n.className = 'badge'; n.textContent = unread[u.id]; b.append(n); }
    if (current && current.type === 'dm' && current.id === u.id) b.classList.add('active');
    b.onclick = () => selectDM(u);
    li.append(b); ul.append(li);
  });
  const total = Object.values(unread).reduce((a, b) => a + b, 0);
  $('unread-total').textContent = total; $('unread-total').classList.toggle('hidden', !total);
}
function upsertContact(u) {
  if (!contacts.some((c) => c.id === u.id)) contacts.push(u);
  contacts.sort((a, b) => a.username.localeCompare(b.username, 'es', { sensitivity: 'base' }));
  renderContacts();
}
$('add-contact').onclick = () => openDialog({
  title: 'Añadir contacto', label: 'Nombre de usuario', ok: 'Añadir',
  onSubmit: async (username) => {
    const u = await api('/api/contacts', 'POST', { username });
    upsertContact(u); toast(u.username + ' añadido a tus contactos'); closeSidebar(); selectDM(u);
  },
  onInput: async (q) => {
    // Sugerencias mientras se escribe
    clearTimeout(openDialog.t);
    openDialog.t = setTimeout(async () => {
      const list = $('dialog-list'); list.innerHTML = '';
      if (!q) return;
      const users = await api('/api/users?q=' + encodeURIComponent(q)).catch(() => []);
      users.forEach((u) => {
        const li = document.createElement('li'), b = document.createElement('button'), av = document.createElement('span'), n = document.createElement('span');
        b.type = 'button'; av.className = 'avatar'; avatar(av, u); n.textContent = u.username; b.append(av, n);
        if (u.isContact) { const s = document.createElement('small'); s.textContent = 'ya es contacto'; b.append(s); }
        b.onclick = () => { $('dialog-input').value = u.username; list.innerHTML = ''; $('dialog-input').focus(); };
        li.append(b); list.append(li);
      });
    }, 200);
  },
});
$('remove-contact').onclick = async () => {
  if (!current || current.type !== 'dm') return;
  const u = current.user;
  try {
    await api('/api/contacts/' + u.id, 'DELETE');
    contacts = contacts.filter((c) => c.id !== u.id); delete unread[u.id];
    toast(u.username + ' eliminado de tus contactos');
    selectChannel(channels[0]);
  } catch (err) { toast(err.message); }
};

// ----- Mensajes -----
function addMessage(m) {
  if (me && m.user.id !== me.id) $('typing').textContent = ''; // quien escribía ya ha enviado
  const box = $('messages');
  const empty = box.querySelector('.empty'); if (empty) empty.remove();
  const row = document.createElement('div'); row.className = 'msg' + (me && m.user.id === me.id ? ' mine' : '');
  const av = document.createElement('span'); av.className = 'avatar'; avatar(av, m.user);
  const wrap = document.createElement('div'); wrap.className = 'bubble';
  const head = document.createElement('div'); head.className = 'msg-head';
  const name = document.createElement('span'); name.className = 'msg-user'; name.textContent = m.user.username; name.style.color = m.user.color;
  const time = document.createElement('span'); time.className = 'msg-time'; time.textContent = fmtTime(m.createdAt);
  const body = document.createElement('div'); body.className = 'msg-body'; body.textContent = m.content; // textContent evita XSS
  head.append(name, time); wrap.append(head, body); row.append(av, wrap); box.append(row);
  box.scrollTop = box.scrollHeight;
}
function showHistory(msgs, emptyText) {
  $('messages').innerHTML = '';
  if (!msgs.length) {
    const p = document.createElement('p'); p.className = 'empty'; p.textContent = emptyText; $('messages').append(p);
  }
  msgs.forEach(addMessage);
}
function setHeader(icon, title, placeholder) {
  $('chat-icon').textContent = icon; $('channel-title').textContent = title;
  $('input').placeholder = placeholder; $('typing').textContent = '';
}
function updateDMStatus() {
  if (current && current.type === 'dm') $('chat-status').textContent = onlineIds.has(current.id) ? 'en línea' : 'desconectado';
  else $('chat-status').textContent = '';
}
async function selectChannel(c) {
  current = { type: 'channel', id: c.id, name: c.name };
  renderChannels(); renderContacts();
  setHeader('#', c.name, 'Enviar mensaje a #' + c.name);
  $('remove-contact').classList.add('hidden'); updateDMStatus();
  socket.emit('channel:join', c.id);
  const msgs = await api(`/api/channels/${c.id}/messages`);
  if (current.type === 'channel' && current.id === c.id) showHistory(msgs, 'Todavía no hay mensajes en #' + c.name + '. ¡Escribe el primero!');
}
async function selectDM(u) {
  current = { type: 'dm', id: u.id, user: u };
  delete unread[u.id];
  renderChannels(); renderContacts(); closeSidebar();
  setHeader('@', u.username, 'Mensaje privado a ' + u.username);
  $('remove-contact').classList.remove('hidden'); updateDMStatus();
  const msgs = await api(`/api/dm/${u.id}/messages`);
  if (current.type === 'dm' && current.id === u.id) showHistory(msgs, 'Este es el principio de tu conversación privada con ' + u.username + '.');
}

$('composer').onsubmit = (e) => {
  e.preventDefault();
  const content = $('input').value.trim();
  if (!content || !current) return;
  const done = (r) => { if (r && r.error) toast(r.error); };
  if (current.type === 'dm') socket.emit('dm:send', { toId: current.id, content }, done);
  else socket.emit('message:send', { channelId: current.id, content }, done);
  $('input').value = '';
};
let lastTyping = 0;
$('input').oninput = () => {
  if (!current || Date.now() - lastTyping < 1500) return;
  lastTyping = Date.now();
  socket.emit(current.type === 'dm' ? 'dm:typing' : 'typing', current.id);
};
function showTyping(username) {
  $('typing').textContent = username + ' está escribiendo…';
  clearTimeout(typingTimers.t); typingTimers.t = setTimeout(() => ($('typing').textContent = ''), 2500);
}
$('add-channel').onclick = () => openDialog({
  title: 'Crear canal', label: 'Nombre (a-z, 0-9 y guiones)', ok: 'Crear',
  onSubmit: async (name) => {
    const c = await api('/api/channels', 'POST', { name });
    if (!channels.some((x) => x.id === c.id)) channels.push(c);
    selectChannel(c);
  },
});

function renderOnline(list) {
  onlineIds = new Set(list.map((u) => u.id));
  const ul = $('online'); ul.innerHTML = '';
  $('online-title').textContent = list.length + ' en línea';
  list.forEach((u) => {
    const li = document.createElement('li'), av = document.createElement('span'), n = document.createElement('span');
    av.className = 'avatar'; avatar(av, u); n.textContent = u.username; li.append(av, n); ul.append(li);
  });
  renderContacts(); updateDMStatus();
}

// ----- Tema claro / oscuro -----
document.querySelectorAll('[data-theme-toggle]').forEach((b) => {
  b.onclick = () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('lumo_theme', next);
  };
});

// ----- Panel de usuarios en línea -----
$('online-btn').onclick = (e) => {
  e.stopPropagation();
  const open = $('online-panel').classList.toggle('hidden') === false;
  $('online-btn').setAttribute('aria-expanded', open);
};
document.addEventListener('click', (e) => {
  if (!$('online-panel').contains(e.target)) { $('online-panel').classList.add('hidden'); $('online-btn').setAttribute('aria-expanded', false); }
});

// ----- Arranque -----
async function start(user) {
  me = user;
  $('auth').classList.add('hidden'); $('app').classList.remove('hidden');
  avatar($('me-avatar'), me); $('me-name').textContent = me.username;
  if (socket) socket.disconnect();
  socket = io({ auth: { token } });
  socket.on('message:new', (m) => { if (current && current.type === 'channel' && m.channelId === current.id) addMessage(m); });
  socket.on('channel:new', (c) => { if (!channels.some((x) => x.id === c.id)) { channels.push(c); renderChannels(); } });
  socket.on('presence', renderOnline);
  socket.on('typing', ({ channelId, username }) => {
    if (current && current.type === 'channel' && channelId === current.id) showTyping(username);
  });
  socket.on('contact:new', (u) => { upsertContact(u); toast(u.username + ' te ha añadido como contacto'); });
  socket.on('dm:new', (m) => {
    const other = m.fromId === me.id ? m.toId : m.fromId;
    if (current && current.type === 'dm' && current.id === other) return addMessage(m);
    if (m.fromId !== me.id && contacts.some((c) => c.id === other)) { unread[other] = (unread[other] || 0) + 1; renderContacts(); }
  });
  socket.on('dm:typing', ({ fromId, username }) => {
    if (current && current.type === 'dm' && current.id === fromId) showTyping(username);
  });
  socket.on('connect_error', showAuth);
  [channels, contacts] = await Promise.all([api('/api/channels'), api('/api/contacts')]);
  renderContacts();
  await new Promise((r) => (socket.connected ? r() : socket.once('connect', r)));
  await selectChannel(channels[0]);
}

(async () => {
  if (!token) return showAuth();
  try { const { user } = await api('/api/me'); await start(user); }
  catch { localStorage.removeItem('lumo_token'); token = null; showAuth(); }
})();
