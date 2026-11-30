import {
  api, clearTotpKeys, createSalt, decrypt, deriveKey, encrypt, exportKey, generateTOTP,
  importKey, normalizeSecret, readCache, readVault, writeCache, writeVault,
} from './vault.js';
import { setupQr } from './qr.js';
import { normalizeRecoveryCodes, setupRecoveryEditor } from './recovery.js';
import { setupQuickTotp } from './quick-totp.js';

const byId = (id) => document.getElementById(id);
const SESSION = 'tiger2af-vault';
const SIGNOUT = 'tiger2af-signout';
const GROUPS = [
  { id: 'google', label: 'Google', pattern: /\b(?:google|gmail)\b|谷歌/i },
  { id: 'aws', label: 'AWS', pattern: /\b(?:aws|amazon web services)\b/i },
  { id: 'github', label: 'GitHub', pattern: /\bgithub\b/i },
  { id: 'microsoft', label: '微软', pattern: /\b(?:microsoft|azure|outlook|office\s*365|hotmail)\b|微软/i },
  { id: 'other', label: '其它' },
];
const access = byId('access-screen');
const workspace = byId('main-app');
const vaultForm = byId('vault-form');
const password = byId('vault-password');
const confirmPassword = byId('vault-confirm');
const googleLogin = byId('google-login');
const search = byId('search-input');
const tokenList = byId('token-list');
const groupFilters = byId('group-filters');
const addName = byId('key-name');
const addGroup = byId('key-group');
const editGroup = byId('edit-group');
const addRecovery = setupRecoveryEditor(byId('add-recovery'));
const editRecovery = setupRecoveryEditor(byId('edit-recovery'));

let account = null;
let prepared = null;
let active = null;
let queue = Promise.resolve();
let renderVersion = 0;
let lastStep = -1;
let toastTimer;
let authTimer;
let refreshVersion = 0;
let configured = true;
let selectedGroup = 'all';
let addGroupChosen = false;
let addIssuer = '';
let serverEpochAtZero = null;
let pendingClockSync = null;
const quickTotp = setupQuickTotp({
  canUse: () => account?.expiresAt > Date.now(),
  codeTime,
  syncCodeTime,
});

function codeTime() {
  return serverEpochAtZero === null ? Date.now() : serverEpochAtZero + performance.now();
}

function syncCodeTime() {
  if (!navigator.onLine || pendingClockSync) return pendingClockSync;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);
  const start = performance.now();
  pendingClockSync = api('time', { signal: controller.signal }).then(({ unixMs }) => {
    const end = performance.now();
    if (Number.isSafeInteger(unixMs) && end - start < 4000) {
      // Approximate the server timestamp at the midpoint of the round trip.
      serverEpochAtZero = unixMs - (start + end) / 2;
      tick();
    }
  }).catch(() => {}).finally(() => {
    clearTimeout(timeout);
    pendingClockSync = null;
  });
  return pendingClockSync;
}

function keyGroup(name, id) {
  const explicit = GROUPS.find((group) => group.id === id);
  if (explicit) return explicit;
  if (!/^[^\s@]+@[^\s@]+$/.test(name.trim())) {
    const inferred = GROUPS.find((group) => group.pattern?.test(name));
    if (inferred) return inferred;
  }
  return GROUPS.at(-1);
}

function keyIdentity({ name, group }) {
  return JSON.stringify([keyGroup(name, group).id, name]);
}

function message(id, text) {
  const element = byId(id);
  element.textContent = text;
  element.hidden = !text;
}

function toast(text) {
  clearTimeout(toastTimer);
  message('toast', text);
  toastTimer = setTimeout(() => message('toast', ''), 3200);
}

function notice(text, retry = true) {
  message('sync-text', text);
  byId('sync-notice').hidden = !text;
  byId('retry-sync').hidden = !retry;
}

function setAccount(value) {
  if (!value || value.id !== account?.id) quickTotp.close();
  account = value;
  clearTimeout(authTimer);
  byId('account-controls').hidden = !value;
  const email = byId('account-email');
  email.textContent = value?.email || '';
  email.title = email.textContent;
  if (value) {
    authTimer = setTimeout(() => {
      hideVault();
      setAccount(null);
      showAccess({ error: '登录已到期，请重新使用 Google 登录。' });
    }, Math.max(0, value.expiresAt - Date.now()));
  }
}

function showAccess({ record, error = '', mode = 'google' } = {}) {
  workspace.hidden = true;
  access.hidden = false;
  googleLogin.hidden = mode !== 'google';
  vaultForm.hidden = mode !== 'vault';
  byId('retry-session').hidden = mode !== 'retry';
  password.value = '';
  confirmPassword.value = '';
  prepared = record;
  if (mode === 'vault') {
    const setup = !record;
    byId('access-title').textContent = setup ? '创建保险库' : '解锁保险库';
    byId('access-description').textContent = setup
      ? '设置至少 12 个字符的口令，用于在设备上加密和解密你的双重验证密钥。'
      : '输入保险库口令，在此设备上解密你的双重验证密钥。';
    byId('unlock-label').textContent = setup ? '创建保险库' : '解锁保险库';
    byId('confirm-group').hidden = !setup;
    confirmPassword.required = setup;
    password.autocomplete = setup ? 'new-password' : 'current-password';
  } else {
    byId('access-title').textContent = '登录保险库';
    byId('access-description').textContent = '用 Google 账号登录，管理双重验证码。';
  }
  message('access-error', error);
}

function hideVault() {
  active = null;
  prepared = null;
  renderVersion += 1;
  lastStep = -1;
  tokenList.replaceChildren();
  search.value = '';
  selectedGroup = 'all';
  clearTotpKeys();
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  byId('tab-manual').reset();
  sessionStorage.removeItem(SESSION);
}

function readTabSession() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(SESSION));
    return saved?.account?.expiresAt > Date.now() ? saved : null;
  } catch {
    return null;
  }
}

async function openVault(owner, key, record, entries, offline = false) {
  const keyData = await exportKey(key);
  if (!offline) await syncCodeTime();
  if (owner !== account) return;
  active = { owner, key, record, entries, conflict: null, offline };
  sessionStorage.setItem(SESSION, JSON.stringify({ account: owner, key: keyData }));
  access.hidden = true;
  workspace.hidden = false;
  notice(offline ? '当前离线。验证码仍可使用，更改会在联网后同步。' : '', !offline);
  renderTokens();
  if (!offline && record.dirty) syncNow();
}

function authError() {
  const url = new URL(location.href);
  const code = url.searchParams.get('auth');
  if (code) {
    url.searchParams.delete('auth');
    history.replaceState(null, '', url);
  }
  return {
    expired: '登录请求已过期，请重新尝试。',
    cancelled: 'Google 登录已取消。',
    restricted: '此站点仅允许所有者的 Google 账号登录。',
    failed: 'Google 登录未完成，请重试或检查 OAuth 配置。',
  }[code] ?? '';
}

async function loadAccess() {
  const version = ++refreshVersion;
  const tab = readTabSession();
  const loginError = authError();
  try {
    if (localStorage.getItem(SIGNOUT)) {
      await api('auth/logout', { method: 'POST' });
      localStorage.removeItem(SIGNOUT);
    }
    const session = await api('auth/session');
    if (version !== refreshVersion) return;
    configured = session.configured;
    if (active && active.owner.id !== session.account?.id) hideVault();
    setAccount(session.account);
    if (!account) {
      hideVault();
      showAccess({ error: loginError });
      return;
    }

    const owner = account;
    const [cloud, local] = await Promise.all([readVault(owner), readCache(owner.id)]);
    if (owner !== account || version !== refreshVersion) return;
    const record = local?.dirty ? local : cloud;
    if (record && tab?.account.id === owner.id) {
      try {
        const key = await importKey(tab.key);
        const entries = await decrypt(record.data, key);
        if (!record.dirty) await writeCache(owner.id, record);
        await openVault(owner, key, record, entries);
        return;
      } catch {
        sessionStorage.removeItem(SESSION);
      }
    }
    showAccess({ record, mode: 'vault' });
  } catch (error) {
    if (version !== refreshVersion) return;
    if (error.status === undefined && tab && !localStorage.getItem(SIGNOUT)
        && (!account || account.id === tab.account.id)) {
      try {
        const local = await readCache(tab.account.id);
        if (local) {
          const key = await importKey(tab.key);
          const entries = await decrypt(local.data, key);
          if (version !== refreshVersion) return;
          setAccount(tab.account);
          await openVault(tab.account, key, local, entries, true);
          return;
        }
      } catch {
        sessionStorage.removeItem(SESSION);
      }
    }
    if (error.status === 401) {
      hideVault();
      setAccount(null);
      showAccess({ error: '请重新使用 Google 登录。' });
    } else {
      showAccess({ mode: 'retry', error: '暂时无法连接，请联网后重试。' });
    }
  }
}

function enqueue(task) {
  const result = queue.then(task);
  queue = result.catch(() => {});
  return result;
}

function saveToCloud(state) {
  return writeVault(state.owner, state.record).then(async (record) => {
    state.record = record;
    await writeCache(state.owner.id, record);
    if (active === state) notice('');
  });
}

async function fetchLatest(state) {
  if (state !== active) return;
  try {
    const cloud = await readVault(state.owner);
    if (state !== active) return;
    state.offline = false;
    if (!state.record.dirty) {
      if (cloud && cloud.revision !== state.record.revision) {
        const entries = await decrypt(cloud.data, state.key);
        if (state !== active) return;
        state.record = cloud;
        state.entries = entries;
        await writeCache(state.owner.id, cloud);
        if (state === active) renderTokens();
      }
      notice('');
    } else if (cloud?.salt === state.record.salt && cloud.data === state.record.data) {
      state.record = cloud;
      await writeCache(state.owner.id, cloud);
      if (state === active) notice('');
    } else if ((cloud?.revision ?? null) === state.record.revision) {
      await saveToCloud(state);
    } else if (cloud) {
      state.conflict = cloud;
      byId('local-update-time').textContent = new Date(state.record.updatedAt).toLocaleString('zh-CN');
      byId('cloud-update-time').textContent = new Date(cloud.updatedAt).toLocaleString('zh-CN');
      if (!byId('conflict-modal').open) byId('conflict-modal').showModal();
      notice('存在同步冲突，请选择要保留的版本。');
    } else {
      notice('云端版本暂不可用，本地更改已保留。');
    }
  } catch (error) {
    if (state !== active) return;
    if (error.status === 401) {
      hideVault();
      setAccount(null);
      showAccess({ error: 'Google 登录状态已变化，请重新登录。' });
      return;
    }
    state.offline = !navigator.onLine || error.status === undefined;
    notice('暂时无法同步，本地数据仍可使用。', !state.offline || navigator.onLine);
  }
}

function syncNow() {
  const state = active;
  if (state) return enqueue(() => fetchLatest(state));
}

function updateEntries(state, update) {
  return enqueue(async () => {
    if (active !== state || !state) return;
    const entries = update(state.entries);
    const record = {
      ...state.record, data: await encrypt(entries, state.key), updatedAt: Date.now(), dirty: true,
    };
    if (record.data.length > 1_990_000) throw new Error('保险库超过容量上限，请先导出备份并移除部分密钥。');
    let cloudRecord;
    let cloudError;
    if (navigator.onLine && !state.offline && !state.conflict) {
      try {
        cloudRecord = await writeVault(state.owner, record);
        await writeCache(state.owner.id, cloudRecord);
        if (active === state) notice('');
      } catch (error) {
        cloudError = error;
      }
    }
    if (!cloudRecord) {
      if (!await writeCache(state.owner.id, record)) throw new Error('保存失败，请联网后重试。');
      if (active === state) notice('更改已保存到此设备，等待同步。', navigator.onLine);
    }

    state.record = cloudRecord || record;
    state.entries = entries;
    if (active === state) renderTokens();
    if ([401, 409].includes(cloudError?.status) || (!cloudRecord && state.offline && navigator.onLine)) syncNow();
  });
}

vaultForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const owner = account;
  if (!owner) return;
  const button = byId('unlock-vault');
  const secret = password.value;
  const previous = prepared;
  const setup = !previous;
  message('access-error', '');
  if (setup && secret.length < 12) {
    message('access-error', '请输入至少 12 个字符的保险库口令。');
    return;
  }
  if (setup && secret !== confirmPassword.value) {
    message('access-error', '两次输入的口令不一致。');
    return;
  }
  button.disabled = true;
  try {
    const salt = previous?.salt || createSalt();
    const key = await deriveKey(secret, salt);
    let record = previous;
    let entries = [];
    if (previous) {
      entries = await decrypt(previous.data, key);
    } else {
      record = await writeVault(owner, { salt, data: await encrypt([], key), revision: null });
    }
    if (!record.dirty) await writeCache(owner.id, record);
    password.value = '';
    confirmPassword.value = '';
    await openVault(owner, key, record, entries);
  } catch (error) {
    if (owner !== account) return;
    if ([401, 409].includes(error.status)) await loadAccess();
    else message('access-error', setup ? '暂时无法创建保险库，请联网后重试。' : '无法解锁，请检查保险库口令。');
  } finally {
    button.disabled = false;
  }
});

byId('logout').addEventListener('click', async () => {
  refreshVersion += 1;
  hideVault();
  setAccount(null);
  localStorage.setItem(SIGNOUT, crypto.randomUUID());
  showAccess({ mode: 'retry' });
  await loadAccess();
});
window.addEventListener('storage', (event) => {
  if (event.key !== SIGNOUT) return;
  if (!event.newValue) {
    loadAccess();
    return;
  }
  refreshVersion += 1;
  hideVault();
  setAccount(null);
  showAccess({ mode: 'retry' });
});
googleLogin.addEventListener('click', (event) => {
  if (configured) return;
  event.preventDefault();
  message('access-error', '此实例尚未配置 Google 登录，请参照项目部署说明。');
});
byId('retry-session').addEventListener('click', loadAccess);
byId('retry-sync').addEventListener('click', syncNow);

async function resolveConflict(useCloud) {
  const state = active;
  if (!state?.conflict) return;
  await enqueue(async () => {
    if (active !== state) return;
    try {
      const cloud = state.conflict;
      if (useCloud) {
        const entries = await decrypt(cloud.data, state.key);
        state.entries = entries;
        state.record = cloud;
        await writeCache(state.owner.id, cloud);
      } else {
        const latest = await writeVault(state.owner, { ...state.record, revision: cloud.revision });
        state.record = latest;
        await writeCache(state.owner.id, latest);
      }
      state.conflict = null;
      if (state !== active) return;
      byId('conflict-modal').close();
      notice('');
      renderTokens();
    } catch {
      byId('conflict-modal').close();
      notice('同步未完成，本地更改已保留。');
      toast('同步失败，请重试或先导出备份。');
    }
  });
}
byId('keep-local').addEventListener('click', () => resolveConflict(false));
byId('keep-cloud').addEventListener('click', () => resolveConflict(true));

function renderTokens() {
  const state = active;
  if (!state) return;
  const filter = search.value.trim().toLowerCase();
  const entries = state.entries.map((entry) => ({ entry, group: keyGroup(entry.name, entry.group) }))
    .filter(({ entry, group }) => (selectedGroup === 'all' || group.id === selectedGroup)
      && entry.name.toLowerCase().includes(filter));
  byId('vault-summary').textContent = state.entries.length + ' 项密钥';
  byId('empty-state').hidden = state.entries.length !== 0;
  message('no-results', entries.length === 0 && state.entries.length > 0
    ? (filter ? '没有找到匹配的密钥。' : '这个分组还没有密钥。')
    : '');
  byId('search-clear').hidden = !search.value;
  byId('export-keys').disabled = state.entries.length === 0;
  for (const button of groupFilters.children) {
    button.setAttribute('aria-pressed', String(button.dataset.group === selectedGroup));
  }

  const fragment = document.createDocumentFragment();
  for (const { entry, group } of entries) {
    const card = byId('token-template').content.firstElementChild.cloneNode(true);
    card.dataset.keyId = entry.id;
    card.querySelector('.token-avatar').textContent = Array.from(entry.name)[0].toUpperCase();
    card.querySelector('.token-name').textContent = entry.name;
    card.querySelector('.token-name').title = entry.name;
    card.querySelector('.token-group').textContent = group.label;
    fragment.append(card);
  }
  renderVersion += 1;
  tokenList.replaceChildren(fragment);
  lastStep = -1;
  tick();
}

function tick() {
  quickTotp.refresh();
  const state = active;
  if (!state) return;
  if (Date.now() >= state.owner.expiresAt) {
    hideVault();
    setAccount(null);
    showAccess({ error: '登录已到期，请重新使用 Google 登录。' });
    return;
  }
  const time = codeTime();
  const step = Math.floor(time / 30000);
  const remaining = 30 - Math.floor(time / 1000) % 30;
  const newCode = step !== lastStep;
  const version = renderVersion;
  lastStep = step;
  const entries = newCode ? new Map(state.entries.map((entry) => [entry.id, entry])) : null;
  for (const card of tokenList.children) {
    card.querySelector('.ring-text').textContent = remaining;
    card.querySelector('.ring-progress').setAttribute('stroke-dashoffset', 30 - remaining);
    card.querySelector('.progress-ring').classList.toggle('expiring', remaining <= 5);
    if (!newCode) continue;
    const entry = entries.get(card.dataset.keyId);
    const codeLabel = card.querySelector('.token-code');
    generateTOTP(entry.secret, time).then((code) => {
      if (version === renderVersion && lastStep === step) {
        codeLabel.textContent = code.slice(0, 3) + ' ' + code.slice(3);
      }
    }).catch(() => { if (version === renderVersion) codeLabel.textContent = '—'; });
  }
}

async function copyCode(entry) {
  try {
    await navigator.clipboard.writeText(await generateTOTP(entry.secret, codeTime()));
    toast('验证码已复制');
  } catch {
    toast('无法访问剪贴板，请手动复制验证码。');
  }
}

tokenList.addEventListener('click', (event) => {
  const card = event.target.closest('.token-item');
  const entry = active?.entries.find((item) => item.id === card?.dataset.keyId);
  if (!entry) return;
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (action === 'edit') {
    message('edit-error', '');
    byId('edit-id').value = entry.id;
    byId('edit-name').value = entry.name;
    byId('edit-secret').value = '';
    editGroup.value = keyGroup(entry.name, entry.group).id;
    editRecovery.reset(entry.recoveryCodes);
    byId('edit-modal').showModal();
    byId('edit-name').select();
  } else if (action === 'delete') {
    byId('delete-id').value = entry.id;
    byId('delete-copy').textContent = '确定删除「' + entry.name + '」？';
    byId('delete-modal').showModal();
  } else {
    copyCode(entry);
  }
});

function bindForm(id, handler, errorId) {
  const form = byId(id);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const state = active;
    if (!state) return;
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    if (errorId) message(errorId, '');
    try {
      await handler(state);
      if (state === active) form.closest('dialog').close();
    } catch (error) {
      if (errorId) message(errorId, error.message);
      else toast(error.message);
    } finally {
      submit.disabled = false;
    }
  });
}

async function validatedSecret(raw) {
  const secret = normalizeSecret(raw);
  try {
    await generateTOTP(secret, codeTime());
  } catch {
    throw new Error('请输入有效的 Base32 密钥。');
  }
  return secret;
}

bindForm('tab-manual', async (state) => {
  const name = addName.value.trim();
  const group = addGroup.value;
  if (!name) throw new Error('请输入邮箱或账号。');
  const secret = await validatedSecret(byId('key-secret').value);
  const recoveryCodes = await addRecovery.values();
  const key = { id: crypto.randomUUID(), name, secret, group, recoveryCodes };
  const identity = keyIdentity(key);
  await updateEntries(state, (entries) => {
    if (entries.some((entry) => keyIdentity(entry) === identity)) throw new Error('此分组中已有同名账号。');
    return [...entries, key];
  });
}, 'add-error');

bindForm('edit-form', async (state) => {
  const id = byId('edit-id').value;
  const name = byId('edit-name').value.trim();
  const group = editGroup.value;
  if (!name) throw new Error('请输入邮箱或账号。');
  const replacement = byId('edit-secret').value.trim();
  const newSecret = replacement ? await validatedSecret(replacement) : null;
  const identity = keyIdentity({ name, group });
  const recoveryCodes = await editRecovery.values();
  return updateEntries(state, (entries) => {
    if (entries.some((entry) => entry.id !== id && keyIdentity(entry) === identity)) throw new Error('此分组中已有同名账号。');
    return entries.map((entry) => entry.id === id
      ? { ...entry, name, group, recoveryCodes, secret: newSecret ?? entry.secret }
      : entry);
  });
}, 'edit-error');

bindForm('delete-form', (state) => {
  const id = byId('delete-id').value;
  return updateEntries(state, (entries) => entries.filter((entry) => entry.id !== id));
});

for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => button.closest('dialog').close());
}
for (const { id, label } of [{ id: 'all', label: '全部' }, ...GROUPS]) {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.group = id;
  button.textContent = label;
  groupFilters.append(button);
}
groupFilters.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-group]');
  if (!button) return;
  selectedGroup = button.dataset.group;
  renderTokens();
});
for (const { id, label } of GROUPS) {
  addGroup.add(new Option(label, id));
  editGroup.add(new Option(label, id));
}
function suggestAddGroup() {
  if (!addGroupChosen) addGroup.value = keyGroup(addIssuer || addName.value).id;
}
addName.addEventListener('input', suggestAddGroup);
addGroup.addEventListener('change', () => { addGroupChosen = true; });
byId('open-add').addEventListener('click', () => {
  byId('tab-manual').reset();
  addRecovery.reset();
  addIssuer = '';
  addGroupChosen = selectedGroup !== 'all';
  addGroup.value = addGroupChosen ? selectedGroup : 'other';
  message('add-error', '');
  byId('add-modal').showModal();
  addName.focus();
});
byId('add-modal').addEventListener('close', () => addRecovery.reset());
byId('edit-modal').addEventListener('close', () => {
  editRecovery.reset();
  byId('edit-secret').value = '';
});
setupQr({
  fill(name, secret, issuer) {
    addName.value = name.slice(0, 200);
    byId('key-secret').value = secret;
    addIssuer = issuer;
    suggestAddGroup();
    addName.focus();
  },
  error: (text) => message('add-error', text),
});
search.addEventListener('input', renderTokens);
byId('search-clear').addEventListener('click', () => {
  search.value = '';
  search.focus();
  renderTokens();
});

const backup = byId('backup-file');
byId('import-keys').addEventListener('click', () => backup.click());
backup.addEventListener('change', async () => {
  const file = backup.files[0];
  backup.value = '';
  const state = active;
  if (!file || !state) return;
  if (file.size > 1024 * 1024) {
    toast('请选择 1 MB 以内的 JSON 备份。');
    return;
  }
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data?.keys)) throw new Error('无效的备份文件。');
    const candidates = [];
    for (const item of data.keys) {
      if (typeof item?.name !== 'string' || typeof item.secret !== 'string') continue;
      const name = item.name.trim();
      if (!name || name.length > 200) continue;
      const secret = normalizeSecret(item.secret);
      try {
        await generateTOTP(secret, Date.now());
        const recoveryCodes = normalizeRecoveryCodes(item.recoveryCodes);
        candidates.push({ id: crypto.randomUUID(), name, secret, group: keyGroup(name, item.group).id, recoveryCodes });
      } catch { /* Skip invalid secrets. */ }
    }
    let imported = 0;
    if (candidates.length) await updateEntries(state, (entries) => {
      const identities = new Set(entries.map(keyIdentity));
      const additions = candidates.filter((entry) => {
        const identity = keyIdentity(entry);
        if (identities.has(identity)) return false;
        identities.add(identity);
        return true;
      });
      imported = additions.length;
      return [...entries, ...additions];
    });
    if (active === state) toast('已导入 ' + imported + ' 项，跳过 ' + (data.keys.length - imported) + ' 项。');
  } catch (error) {
    toast(error instanceof SyntaxError ? '无效的 JSON 备份文件。' : error.message);
  }
});

byId('export-keys').addEventListener('click', () => {
  if (!active?.entries.length) return;
  const keys = active.entries.map(({ name, secret, group, recoveryCodes }) => ({
    name, secret, group: keyGroup(name, group).id, ...(recoveryCodes?.length && { recoveryCodes }),
  }));
  const contents = keys.some((key) => key.recoveryCodes) ? '明文密钥和备用验证码' : '明文密钥';
  if (!confirm('导出的 JSON 文件包含' + contents + '，请妥善保管。继续导出？')) return;
  const data = { version: 1, exported_at: new Date().toISOString(), keys };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'tiger2AF-backup-' + new Date().toISOString().slice(0, 10) + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

window.addEventListener('online', () => {
  if (quickTotp.open) syncCodeTime();
  if (active) {
    syncCodeTime();
    syncNow();
  } else loadAccess();
});
window.addEventListener('offline', () => {
  if (!active) return;
  active.offline = true;
  notice('当前离线。验证码仍可使用，更改会在联网后同步。', false);
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && (active || quickTotp.open)) {
    tick();
    syncCodeTime();
  }
});
setInterval(tick, 500);
setInterval(() => { if ((active || quickTotp.open) && !document.hidden) syncCodeTime(); }, 5 * 60 * 1000);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/service-worker.js').catch(() => {});
}

loadAccess();
