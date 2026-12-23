import { esc, icons } from './ui.js';
import { formatMoney } from './state.js';

let swiper = null;
let renderId = 0;

function card(product) {
  return `<button class="hero-featured-card" type="button" data-product="${esc(product.id)}" aria-label="Ver ${esc(product.name)}">
    <img src="${esc(product.cover)}" alt="" loading="eager">
    <span class="hero-featured-meta"><span>${esc(product.name)}</span><strong>${formatMoney(product.price)}</strong></span>
  </button>`;
}

/** Destacados de la portada: una tarjeta fija, o un carrusel si hay dos o más. */
export async function renderFeatured(container, products) {
  const id = ++renderId;
  swiper?.destroy(true, true);
  swiper = null;

  if (products.length < 2) {
    container.innerHTML = products.map(card).join('');
    return;
  }

  // Sin Swiper la tira se puede desplazar con el dedo o el teclado (ver .featured-swiper en styles.css).
  container.innerHTML = `
    <div class="swiper featured-swiper" aria-label="Productos destacados">
      <div class="swiper-wrapper">${products.map((product) => `<div class="swiper-slide">${card(product)}</div>`).join('')}</div>
    </div>
    <div class="featured-controls">
      <button class="icon-btn featured-prev" type="button">${icons.arrowLeft}</button>
      <div class="featured-dots"></div>
      <button class="icon-btn featured-next" type="button">${icons.arrow}</button>
    </div>`;

  try {
    const [{ S: Swiper }, { default: Navigation }, { default: Pagination }, { default: A11y }] = await Promise.all([
      import('/vendor/swiper/shared/swiper-core.min.mjs'),
      import('/vendor/swiper/modules/navigation.min.mjs'),
      import('/vendor/swiper/modules/pagination.min.mjs'),
      import('/vendor/swiper/modules/a11y.min.mjs'),
    ]);
    if (id !== renderId) return;
    swiper = new Swiper(container.querySelector('.featured-swiper'), {
      modules: [Navigation, Pagination, A11y],
      spaceBetween: 24,
      speed: 450,
      rewind: true,
      navigation: {
        prevEl: container.querySelector('.featured-prev'),
        nextEl: container.querySelector('.featured-next'),
        addIcons: false,
      },
      pagination: { el: container.querySelector('.featured-dots'), clickable: true },
      a11y: {
        prevSlideMessage: 'Producto destacado anterior',
        nextSlideMessage: 'Siguiente producto destacado',
        paginationBulletMessage: 'Ir al destacado {{index}}',
        slideLabelMessage: '{{index}} de {{slidesLength}}',
      },
    });
  } catch {
    container.querySelector('.featured-controls')?.remove();
  }
}
