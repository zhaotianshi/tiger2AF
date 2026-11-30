const TEXT_FILE_LIMIT = 1024 * 1024;
const GOOGLE_ROW = /(?:^|[ \t\u00a0\u202f])(\d{1,2})[.、)][ \t\u00a0\u202f]*(\d{4}[ \t\u00a0\u202f-]*\d{4})(?=$|[ \t\u00a0\u202f])/g;

export function normalizeRecoveryCodes(values) {
  if (!Array.isArray(values)) return [];
  const codes = values.filter((value) => typeof value === 'string').map((value) => {
    return value.trim().replace(/^(\d{4})[ \t\u00a0\u202f-]+(\d{4})$/, '$1$2');
  });
  return [...new Set(codes.filter(Boolean))];
}

export function parseRecoveryFile(text) {
  const lines = text.split(/\r\n?|\n/).map((line) => line.trim());
  const numbered = lines.flatMap((line) => [...line.matchAll(GOOGLE_ROW)]);
  if (numbered.length) {
    numbered.sort((left, right) => Number(left[1]) - Number(right[1]));
    return normalizeRecoveryCodes(numbered.map((match) => match[2]));
  }

  const codes = normalizeRecoveryCodes(lines);
  const googleCodes = codes.filter((code) => /^\d{8}$/.test(code));
  return googleCodes.length ? googleCodes : codes.filter((code) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(code) && /\d/.test(code));
}

export function setupRecoveryEditor(host) {
  const template = document.getElementById('recovery-template');
  const editor = host.appendChild(template.content.firstElementChild.cloneNode(true));
  const fileInput = editor.querySelector('[type=file]');
  const draft = editor.querySelector('textarea');
  const list = editor.querySelector('ul');
  const count = editor.querySelector('.recovery-count');
  const status = editor.querySelector('.recovery-status');
  let codes = [];
  let pending = Promise.resolve();
  let version = 0;

  function showStatus(text) {
    status.textContent = text;
    status.hidden = !text;
  }

  function render() {
    const rows = document.createDocumentFragment();
    for (const [index, code] of codes.entries()) {
      const row = document.createElement('li');
      const text = document.createElement('code');
      const copy = document.createElement('button');
      const remove = document.createElement('button');

      text.textContent = code;
      copy.type = 'button';
      copy.textContent = '复制';
      copy.className = 'button button-quiet';
      copy.setAttribute('aria-label', '复制第 ' + (index + 1) + ' 条备用验证码');
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(code);
          showStatus('已复制备用验证码。');
        } catch {
          showStatus('无法访问剪贴板，请手动复制。');
        }
      });
      remove.type = 'button';
      remove.textContent = '删除';
      remove.className = 'button button-quiet recovery-remove';
      remove.setAttribute('aria-label', '删除第 ' + (index + 1) + ' 条备用验证码');
      remove.addEventListener('click', () => {
        codes.splice(index, 1);
        render();
        showStatus('已从列表移除，保存后生效。');
      });
      row.append(text, copy, remove);
      rows.append(row);
    }

    list.replaceChildren(rows);
    list.hidden = codes.length === 0;
    count.textContent = codes.length ? codes.length + ' 条' : '';
  }

  editor.querySelector('.recovery-import').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files[0];
    const current = version;
    fileInput.value = '';
    if (!file) return;
    if (file.size > TEXT_FILE_LIMIT) {
      showStatus('请选择 1 MB 以内的 TXT 文件。');
      return;
    }

    pending = pending.then(async () => {
      try {
        const imported = parseRecoveryFile(await file.text());
        if (current !== version) return;
        if (!imported.length) {
          showStatus('未找到备用验证码。请选择 Google 下载的 TXT 文件或每行一个验证码的文本。');
          return;
        }

        const previousCount = codes.length;
        codes = normalizeRecoveryCodes([...codes, ...imported]);
        render();
        showStatus('已添加 ' + (codes.length - previousCount) + ' 条，保存后同步。');
      } catch {
        if (current === version) showStatus('无法读取 TXT 文件。');
      }
    });
  });

  return {
    reset(values) {
      version += 1;
      pending = Promise.resolve();
      codes = normalizeRecoveryCodes(values);
      editor.open = false;
      draft.value = '';
      fileInput.value = '';
      showStatus('');
      render();
    },
    async values() {
      await pending;
      return normalizeRecoveryCodes([...codes, ...draft.value.split(/\r\n?|\n/)]);
    },
  };
}
