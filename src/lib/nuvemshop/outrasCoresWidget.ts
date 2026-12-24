/**
 * Script "Outras cores disponíveis" (JavaScript puro, sem dependências) para a página de
 * produto da Nuvemshop. Servido pelo ERP em `/api/public/familia/widget.js`.
 *
 * Como funciona: o tema coloca `<div data-outras-cores data-product-id="{{ product.id }}"></div>`
 * (e opcionalmente `data-store-id`). O script consulta `/api/public/familia` e desenha miniaturas
 * com link para a página de CADA produto irmão. Se não houver irmãos, não desenha nada.
 *
 * Segurança do script: só usa `textContent`/`setAttribute` (nunca `innerHTML`); só aceita URLs http(s);
 * qualquer erro é silencioso para não quebrar a página da loja.
 */
export const OUTRAS_CORES_WIDGET_SOURCE = `(function () {
  'use strict';
  var STYLE_ID = 'sc-outras-cores-style';
  var CSS = '.sc-oc{margin:16px 0;font-family:inherit}' +
    '.sc-oc-title{font-size:14px;font-weight:600;margin:0 0 8px}' +
    '.sc-oc-list{display:flex;flex-wrap:wrap;gap:10px;list-style:none;margin:0;padding:0}' +
    '.sc-oc-item{display:block;width:64px;text-align:center;text-decoration:none;color:inherit;font-size:12px;line-height:1.2}' +
    '.sc-oc-item img{display:block;width:64px;height:64px;object-fit:cover;border:1px solid #ddd;border-radius:6px}' +
    '.sc-oc-item:hover img,.sc-oc-item:focus img{border-color:#333}' +
    '.sc-oc-label{display:block;margin-top:4px;word-break:break-word}' +
    '.sc-oc-noimg{display:flex;align-items:center;justify-content:center;width:64px;height:64px;border:1px solid #ddd;border-radius:6px;background:#f5f5f5;font-size:18px;font-weight:600;color:#555}';

  // Só URL ABSOLUTA http(s) em texto. null/undefined/relativa/javascript:/data: → null (nunca vira "…/null").
  function safeUrl(value) {
    if (typeof value !== 'string' || !value) return null;
    try { var u = new URL(value); return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : null; }
    catch (e) { return null; }
  }

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var st = document.createElement('style');
    st.id = STYLE_ID;
    st.appendChild(document.createTextNode(CSS));
    (document.head || document.documentElement).appendChild(st);
  }

  function render(holder, items) {
    var wrap = document.createElement('div');
    wrap.className = 'sc-oc';
    var title = document.createElement('p');
    title.className = 'sc-oc-title';
    title.textContent = holder.getAttribute('data-title') || 'Outras cores disponíveis';
    wrap.appendChild(title);
    var list = document.createElement('ul');
    list.className = 'sc-oc-list';
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var href = safeUrl(it && it.url);
      if (!href) continue;
      var li = document.createElement('li');
      var a = document.createElement('a');
      a.className = 'sc-oc-item';
      a.setAttribute('href', href);
      a.setAttribute('title', String(it.color || it.name || ''));
      var img = safeUrl(it.image);
      if (img) {
        var el = document.createElement('img');
        el.setAttribute('src', img);
        el.setAttribute('alt', String(it.color || it.name || ''));
        el.setAttribute('loading', 'lazy');
        a.appendChild(el);
      } else {
        var ph = document.createElement('span');
        ph.className = 'sc-oc-noimg';
        ph.setAttribute('aria-hidden', 'true');
        ph.textContent = String(it.color || it.name || '').charAt(0).toUpperCase();
        a.appendChild(ph);
      }
      var label = document.createElement('span');
      label.className = 'sc-oc-label';
      label.textContent = String(it.color || it.name || '');
      a.appendChild(label);
      li.appendChild(a);
      list.appendChild(li);
    }
    if (!list.childNodes.length) return;
    wrap.appendChild(list);
    ensureStyle();
    holder.appendChild(wrap);
  }

  function run() {
    var holder = document.querySelector('[data-outras-cores]');
    if (!holder || holder.getAttribute('data-sc-loaded') === '1') return;
    var LS = window.LS || {};
    var productId = holder.getAttribute('data-product-id') || (LS.product && LS.product.id);
    var storeId = holder.getAttribute('data-store-id') || (LS.store && LS.store.id);
    if (!productId) return;
    var scriptEl = document.currentScript || document.querySelector('script[src*="/api/public/familia/widget.js"]');
    var api = holder.getAttribute('data-api') || (scriptEl && scriptEl.src ? new URL(scriptEl.src).origin : '');
    if (!api) return;
    holder.setAttribute('data-sc-loaded', '1');
    var url = api + '/api/public/familia?np=' + encodeURIComponent(productId) + (storeId ? '&store=' + encodeURIComponent(storeId) : '');
    fetch(url, { method: 'GET', credentials: 'omit' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { if (d && d.items && d.items.length) render(holder, d.items); })
      .catch(function () { /* silencioso: a página da loja nunca deve quebrar */ });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
})();
`
