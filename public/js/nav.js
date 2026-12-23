// Barra superior: menú para celular y sección activa. La usan el inicio y la ficha de producto.
const nav = document.getElementById('mainNav');
const menuBtn = document.getElementById('menuBtn');

function setMenu(open) {
  if (!nav || !menuBtn) return;
  nav.classList.toggle('is-open', open);
  menuBtn.setAttribute('aria-expanded', String(open));
  menuBtn.setAttribute('aria-label', open ? 'Cerrar menú' : 'Abrir menú');
}

const isMenuOpen = () => Boolean(nav?.classList.contains('is-open'));

menuBtn?.addEventListener('click', () => setMenu(!isMenuOpen()));

document.addEventListener('click', (event) => {
  if (!isMenuOpen() || event.target.closest('#menuBtn')) return;
  if (!nav.contains(event.target) || event.target.closest('a, button')) setMenu(false);
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !isMenuOpen()) return;
  setMenu(false);
  menuBtn.focus();
});

window.matchMedia('(min-width: 861px)').addEventListener('change', (event) => {
  if (event.matches) setMenu(false);
});

// Solo en el inicio: marca en la barra la sección que se está viendo.
const sectionLinks = [...(nav?.querySelectorAll('a[href^="#"][data-view="store"]') || [])];
const purchasesLink = nav?.querySelector('[data-view="purchases"]');
let currentView = 'store';
let pendingFrame = 0;

function markCurrentSection() {
  pendingFrame = 0;
  let current = null;
  if (currentView === 'store') {
    const line = window.innerHeight * 0.35;
    for (const link of sectionLinks) {
      const section = document.querySelector(link.getAttribute('href'));
      if (section && section.getBoundingClientRect().top <= line) current = link;
    }
  }
  for (const link of sectionLinks) {
    if (link === current) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}

if (sectionLinks.length) {
  const schedule = () => {
    if (!pendingFrame) pendingFrame = requestAnimationFrame(markCurrentSection);
  };
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  document.addEventListener('cs:view', (event) => {
    currentView = event.detail?.view || 'store';
    if (currentView === 'purchases') purchasesLink?.setAttribute('aria-current', 'page');
    else purchasesLink?.removeAttribute('aria-current');
    schedule();
  });
  schedule();
}

// Al llegar con un enlace como /#preguntas, el catálogo carga después y empuja la sección:
// se corrige la posición hasta que la página se asienta o la persona se desplaza.
const target = sectionLinks.length && window.location.hash.length > 1
  ? document.getElementById(window.location.hash.slice(1))
  : null;
if (target && 'ResizeObserver' in window) {
  const observer = new ResizeObserver(() => target.scrollIntoView({ behavior: 'instant' }));
  const stop = () => observer.disconnect();
  observer.observe(document.getElementById('storeView'));
  for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown']) {
    window.addEventListener(type, stop, { once: true, passive: true });
  }
  window.setTimeout(stop, 5000);
}
