import { config } from '../config.js';
import { ensureFreshProducts, listProducts, productCover } from '../products.js';
import { buildProductMeta, buildRobotsTxt, buildSitemapXml } from '../seo/seo.js';

export async function renderProductPage(req, res, next) {
  await ensureFreshProducts();
  const product = listProducts().find((item) => item.id === req.params.id);
  if (!product) return next();
  product.cover = productCover(product);
  const meta = buildProductMeta(product);
  return res.render('product', {
    product,
    meta,
    storeName: config.storeName,
  });
}

export async function getSitemap(_req, res) {
  await ensureFreshProducts();
  res.setHeader('X-Robots-Tag', 'noindex');
  res.type('application/xml').send(buildSitemapXml(listProducts()));
}

export function getRobots(_req, res) {
  res.type('text/plain').send(buildRobotsTxt());
}
