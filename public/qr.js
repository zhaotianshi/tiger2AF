import { readGoogleTransfer } from './google-transfer.js';

export function setupQr({ fill, error }) {
  const modal = document.getElementById('add-modal');
  const camera = document.getElementById('start-camera');
  const video = document.getElementById('qr-video');
  const canvas = document.getElementById('qr-canvas');
  const status = document.getElementById('qr-camera-status');
  const zone = document.getElementById('upload-zone');
  const upload = document.getElementById('qr-upload');
  const preview = document.getElementById('qr-preview');
  const tabs = modal.querySelectorAll('[data-input-tab]');
  let tab = 'manual';
  let stream;
  let timer;
  let generation = 0;

  function stop() {
    generation += 1;
    clearInterval(timer);
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    video.srcObject = null;
    camera.disabled = false;
    status.textContent = '开启摄像头后对准二维码。';
  }

  function switchTab(next) {
    stop();
    tab = next;
    error('');
    if (preview.hasAttribute('src')) URL.revokeObjectURL(preview.src);
    preview.removeAttribute('src');
    preview.hidden = true;
    for (const button of tabs) {
      const active = button.dataset.inputTab === tab;
      button.setAttribute('aria-pressed', String(active));
      document.getElementById('tab-' + button.dataset.inputTab).hidden = !active;
    }
  }

  function parse(text) {
    try {
      const uri = new URL(text);
      let label, issuer, secret;
      if (uri.protocol === 'otpauth-migration:' && uri.hostname === 'offline') {
        const entry = readGoogleTransfer(uri.searchParams.get('data'));
        if (entry.error) return error(entry.error);
        ({ label, issuer, secret } = entry);
      } else {
        secret = uri.searchParams.get('secret');
        if (uri.protocol !== 'otpauth:' || uri.hostname !== 'totp' || !secret) throw new Error('Invalid QR');
        if ((uri.searchParams.get('algorithm') || 'SHA1').toUpperCase() !== 'SHA1'
            || ![null, '6'].includes(uri.searchParams.get('digits'))
            || ![null, '30'].includes(uri.searchParams.get('period'))) {
          return error('仅支持 6 位、30 秒周期、SHA-1 的 TOTP 密钥。');
        }
        label = decodeURIComponent(uri.pathname.slice(1)).trim();
        issuer = uri.searchParams.get('issuer')?.trim();
      }
      const separator = label.indexOf(':');
      issuer ||= separator > 0 ? label.slice(0, separator).trim() : '';
      const name = label.slice(separator + 1).trim() || issuer || '未命名';
      switchTab('manual');
      fill(name, secret, issuer);
    } catch {
      error('未识别到标准 TOTP 密钥二维码。');
    }
  }

  function detect(source, width, height) {
    const scale = Math.min(1, 1600 / Math.max(width, height));
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    return window.jsQR(data, canvas.width, canvas.height)?.data;
  }

  function available() {
    if (typeof window.jsQR === 'function') return true;
    error('二维码识别暂不可用，请刷新页面或手动输入密钥。');
    return false;
  }

  camera.addEventListener('click', async () => {
    if (!available()) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      error('此浏览器无法访问摄像头。');
      return;
    }
    stop();
    const attempt = generation;
    camera.disabled = true;
    status.textContent = '等待摄像头权限…';
    try {
      const feed = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } });
      if (attempt !== generation || !modal.open) {
        feed.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = feed;
      video.srcObject = feed;
      await video.play();
      if (attempt !== generation) return;
      status.textContent = '正在扫描二维码…';
      timer = setInterval(() => {
        if (!video.videoWidth) return;
        const text = detect(video, video.videoWidth, video.videoHeight);
        if (text) {
          stop();
          parse(text);
        }
      }, 200);
    } catch {
      if (attempt !== generation) return;
      stop();
      error('无法开启摄像头，请检查浏览器权限。');
    }
  });

  async function readImage(file) {
    if (!available()) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 5 * 1024 * 1024) {
      error('请选择 5 MB 以内的 PNG、JPG 或 WebP 图片。');
      return;
    }
    switchTab('upload');
    const attempt = generation;
    const url = URL.createObjectURL(file);
    preview.src = url;
    preview.hidden = false;
    try {
      await preview.decode();
      if (attempt !== generation || !modal.open) return;
      const text = detect(preview, preview.naturalWidth, preview.naturalHeight);
      if (text) parse(text);
      else error('图片中未找到二维码。');
    } catch {
      if (attempt === generation) error('无法读取图片。');
    }
  }

  for (const button of tabs) button.addEventListener('click', () => switchTab(button.dataset.inputTab));
  zone.addEventListener('click', () => upload.click());
  zone.addEventListener('dragover', (event) => { event.preventDefault(); zone.classList.add('dragover'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
  zone.addEventListener('drop', (event) => {
    event.preventDefault();
    zone.classList.remove('dragover');
    const file = event.dataTransfer.files[0];
    if (file) readImage(file);
  });
  upload.addEventListener('change', () => {
    if (upload.files[0]) readImage(upload.files[0]);
    upload.value = '';
  });
  document.addEventListener('paste', (event) => {
    if (!modal.open || tab !== 'upload') return;
    const image = Array.from(event.clipboardData?.files ?? []).find((file) => file.type.startsWith('image/'));
    if (image) readImage(image);
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
  modal.addEventListener('close', () => switchTab('manual'));
}
