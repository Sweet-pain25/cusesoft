(() => {
  const ID = 'wa-bubble';
  const PHONE_RE = /^\d{8,15}$/;

  function normalizePhone(value) {
    return String(value || '').replace(/[^\d]/g, '');
  }

  function buildUrl(phone, message) {
    const digits = normalizePhone(phone);
    if (!PHONE_RE.test(digits)) return '';
    const text = String(message || '').trim();
    const qs = text ? `?text=${encodeURIComponent(text)}` : '';
    return `https://wa.me/${digits}${qs}`;
  }

  function remove() {
    const el = document.getElementById(ID);
    if (el) el.remove();
  }

  function render(config) {
    const wa = config?.whatsapp || {};
    const url = buildUrl(wa.phone, wa.message);
    remove();
    if (!url) return;

    const a = document.createElement('a');
    a.id = ID;
    a.className = 'wa-bubble';
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.setAttribute('aria-label', 'Escríbenos por WhatsApp');
    a.title = 'Escríbenos por WhatsApp';
    a.innerHTML = '<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><path fill="currentColor" d="M19.11 17.53c-.27-.14-1.6-.79-1.85-.88-.25-.09-.43-.14-.61.14-.18.27-.7.88-.86 1.06-.16.18-.32.2-.59.07-.27-.14-1.14-.42-2.17-1.34-.8-.71-1.34-1.59-1.5-1.86-.16-.27-.02-.42.12-.56.12-.12.27-.32.41-.48.14-.16.18-.27.27-.45.09-.18.05-.34-.02-.48-.07-.14-.61-1.48-.84-2.03-.22-.53-.45-.46-.61-.47h-.52c-.18 0-.48.07-.73.34-.25.27-.96.94-.96 2.29 0 1.35.98 2.66 1.12 2.84.14.18 1.93 2.95 4.68 4.14.65.28 1.16.45 1.56.58.66.21 1.26.18 1.73.11.53-.08 1.6-.65 1.83-1.28.23-.63.23-1.17.16-1.28-.07-.11-.25-.18-.52-.32zM16.03 5.33c-5.86 0-10.62 4.76-10.62 10.62 0 1.87.49 3.69 1.42 5.3l-1.51 5.52 5.65-1.48a10.58 10.58 0 0 0 5.06 1.29h.01c5.85 0 10.61-4.76 10.61-10.62S21.88 5.33 16.03 5.33zm0 19.3h-.01a8.8 8.8 0 0 1-4.48-1.23l-.32-.19-3.35.88.89-3.27-.21-.34a8.76 8.76 0 0 1-1.35-4.67c0-4.86 3.96-8.82 8.83-8.82 4.86 0 8.82 3.96 8.82 8.82 0 4.86-3.96 8.82-8.82 8.82z"/></svg>';
    document.body.appendChild(a);
  }

  async function init() {
    try {
      const res = await fetch('/api/config', { headers: { 'Accept': 'application/json' } });
      if (!res.ok) return;
      const config = await res.json();
      render(config);
    } catch {
      // sin burbuja si no se puede cargar config
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
