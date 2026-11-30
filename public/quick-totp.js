import { importTotpKey, normalizeSecret, totpFromKey } from './vault.js';

export function setupQuickTotp({ canUse, codeTime, syncCodeTime }) {
  const dialog = document.getElementById('quick-modal');
  const form = document.getElementById('quick-form');
  const input = document.getElementById('quick-input');
  const error = document.getElementById('quick-error');
  const status = document.getElementById('quick-status');
  const results = document.getElementById('quick-results');
  const countdown = document.getElementById('quick-countdown');
  const list = document.getElementById('quick-list');
  const copyAll = document.getElementById('quick-copy-all');
  let entries = [];
  let codes = [];
  let generation = 0;
  let requestedStep = null;
  let displayedStep = null;
  let clockReady;

  function showError(text) {
    error.textContent = text;
    error.hidden = !text;
  }

  function clearResults() {
    generation += 1;
    entries = [];
    codes = [];
    requestedStep = null;
    displayedStep = null;
    list.replaceChildren();
    results.hidden = true;
    status.textContent = '';
    showError('');
  }

  function clear() {
    form.reset();
    clearResults();
  }

  function close() {
    clear();
    if (dialog.open) dialog.close();
  }

  function refresh() {
    if (!dialog.open) return;
    if (!canUse()) return close();
    if (!entries.length) return;

    const time = codeTime();
    const step = Math.floor(time / 30000);
    countdown.textContent = '剩余 ' + (30 - Math.floor(time / 1000) % 30) + ' 秒';
    if (step === requestedStep) return;

    requestedStep = step;
    const current = generation;
    Promise.all(entries.map(({ key }) => totpFromKey(key, time))).then((values) => {
      if (current !== generation || step !== requestedStep || !dialog.open || !canUse()) return;
      codes = values;
      displayedStep = step;
      entries.forEach(({ output }, index) => { output.textContent = codes[index]; });
    }).catch(() => {
      if (current !== generation || step !== requestedStep) return;
      clearResults();
      showError('暂时无法生成验证码，请重新试一次。');
    });
  }

  async function copy(index) {
    if (!dialog.open || !canUse()) return;
    if (displayedStep !== Math.floor(codeTime() / 30000)) {
      refresh();
      status.textContent = '验证码正在刷新，请稍后再复制。';
      return;
    }
    const current = generation;
    let feedback;
    try {
      await navigator.clipboard.writeText(index === undefined ? codes.join('\n') : codes[index]);
      feedback = '已复制验证码。';
    } catch {
      feedback = '无法访问剪贴板，请手动选中文字复制。';
    }
    if (generation === current && dialog.open) status.textContent = feedback;
  }

  document.getElementById('quick-open').addEventListener('click', () => {
    if (!canUse() || dialog.open) return;
    clear();
    dialog.showModal();
    clockReady = syncCodeTime();
  });
  dialog.addEventListener('close', () => { if (!dialog.open) clear(); });
  window.addEventListener('pagehide', close);
  input.addEventListener('input', clearResults);
  document.getElementById('quick-clear').addEventListener('click', () => {
    clear();
    input.focus();
  });
  copyAll.addEventListener('click', () => copy());

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!dialog.open || !canUse()) return;
    clearResults();
    const current = generation;
    const lines = input.value.split(/\r?\n/).map((text, index) => ({
      text: text.trim(),
      number: index + 1,
    })).filter(({ text }) => text);
    if (!lines.length) return showError('请输入 Base32 密钥。');
    if (lines.length > 100) return showError('每次最多可计算 100 条密钥。');

    const parsed = await Promise.all(lines.map(async ({ text, number }) => {
      const delimiter = text.indexOf('|');
      if (delimiter !== text.lastIndexOf('|')) return { number };
      const label = delimiter < 0 ? '' : text.slice(0, delimiter).trim();
      try {
        const key = await importTotpKey(normalizeSecret(text.slice(delimiter + 1)));
        return { key, label: label || '第 ' + number + ' 行', number };
      } catch {
        return { number };
      }
    }));
    await clockReady;
    if (current !== generation || !dialog.open || !canUse()) return;

    const invalid = parsed.filter(({ key }) => !key).map(({ number }) => number);
    if (invalid.length) showError('第 ' + invalid.join('、') + ' 行的 Base32 密钥格式无效。');
    for (const { key, label } of parsed) {
      if (!key) continue;
      const row = document.createElement('li');
      const title = document.createElement('span');
      const output = document.createElement('code');
      const button = document.createElement('button');
      const index = entries.length;
      title.textContent = label;
      button.type = 'button';
      button.className = 'button button-secondary';
      button.textContent = '复制';
      button.setAttribute('aria-label', '复制 ' + label + ' 的验证码');
      button.addEventListener('click', () => copy(index));
      row.append(title, output, button);
      list.append(row);
      entries.push({ key, output });
    }
    results.hidden = !entries.length;
    copyAll.hidden = entries.length < 2;
    refresh();
  });

  return { close, refresh, get open() { return dialog.open; } };
}
