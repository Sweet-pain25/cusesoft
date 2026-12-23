// Animaciones de entrada con AOS. Los atributos se agregan aquí y no en el HTML:
// si AOS no carga, el contenido se ve igual, sin animación.
const DURATION = 500;
const STEP = 80;

const BLOCKS = '.section-head, .info-band, .faq-copy, .cta-band';
const GROUPS = '.trust-strip, .steps, .accordion';

function animate(element, delay = 0) {
  element.dataset.aos = 'fade-up';
  if (delay) element.dataset.aosDelay = String(delay);
}

export function initMotion() {
  const { AOS } = window;
  if (!AOS || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const store = document.getElementById('storeView');
  if (!store) return;
  store.querySelectorAll(BLOCKS).forEach((element) => animate(element));
  store.querySelectorAll(GROUPS).forEach((group) => {
    [...group.children].forEach((element, index) => animate(element, index * STEP));
  });

  // Al terminar se quitan los atributos para que AOS no frene los efectos al pasar el cursor.
  document.addEventListener('transitionend', ({ target, propertyName }) => {
    if (propertyName !== 'transform' || !target.matches('[data-aos].aos-animate')) return;
    target.removeAttribute('data-aos');
    target.removeAttribute('data-aos-delay');
    target.classList.remove('aos-init', 'aos-animate');
  });

  AOS.init({ duration: DURATION, easing: 'ease-out-cubic', offset: 40, once: true });

  // El catálogo y las vistas cambian el alto de la página: hay que volver a medir.
  const refresh = () => requestAnimationFrame(() => AOS.refresh());
  document.addEventListener('cs:view', refresh);
  const grid = document.getElementById('productGrid');
  if (grid && 'ResizeObserver' in window) new ResizeObserver(refresh).observe(grid);
}

/** Entrada escalonada de las tarjetas. Solo al cargar la página, no al buscar ni al filtrar. */
export function animateCards(cards) {
  if (!window.AOS || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  cards.forEach((card, index) => animate(card, (index % 4) * STEP));
  window.AOS.refreshHard();
}
