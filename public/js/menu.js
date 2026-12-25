// public/js/menu.js  (menu page only)
(async function () {
  const grid = document.getElementById('foodGrid');
  const chips = document.getElementById('chips');
  const search = document.getElementById('searchInput');
  const count = document.getElementById('resultCount');
  const title = document.getElementById('menuTitle');
  const subtitle = document.getElementById('menuSubtitle');

  const params = new URLSearchParams(window.location.search);
  let activeCat = params.get('category') || '';
  let query = (params.get('q') || '').slice(0, 50);
  let categories = [];
  let timer = null;
  search.value = query;

  const info = await Rms.getInfo();
  if (info.is_weekend && info.discount_percent_today > 0) {
    const banner = document.getElementById('weekendBanner');
    banner.textContent = '🎉 Weekend special! ' + info.discount_percent_today + '% OFF is applied automatically to your cart';
    banner.classList.remove('hidden');
  }

  try {
    categories = (await Rms.api('/api/menu/categories')).categories;
  } catch (e) { /* the item list below will show the error */ }

  function renderChips() {
    chips.innerHTML =
      `<button class="chip ${activeCat ? '' : 'active'}" data-cat="">All</button>` +
      categories.map((c) =>
        `<button class="chip ${activeCat === c.slug ? 'active' : ''}" data-cat="${Rms.esc(c.slug)}">${Rms.esc(c.name)}</button>`
      ).join('');
  }

  function updateUrlAndTitle() {
    const p = new URLSearchParams();
    if (activeCat) p.set('category', activeCat);
    if (query) p.set('q', query);
    history.replaceState(null, '', p.toString() ? '?' + p.toString() : window.location.pathname);

    const cat = categories.find((c) => c.slug === activeCat);
    title.textContent = cat ? cat.name : 'Our Menu';
    subtitle.textContent = cat && cat.description
      ? cat.description
      : 'Choose from our freshly cooked dishes. Prices are in Pakistani rupees.';
  }

  async function load() {
    updateUrlAndTitle();
    renderChips();
    grid.innerHTML = '<div class="loading">Loading menu…</div>';

    const p = new URLSearchParams();
    if (activeCat) p.set('category', activeCat);
    if (query) p.set('search', query);

    try {
      const { items } = await Rms.api('/api/menu/items?' + p.toString());
      count.textContent = items.length + (items.length === 1 ? ' dish found' : ' dishes found');
      if (!items.length) {
        grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1"><div class="big">🍽️</div><p>No dishes match your search.</p></div>';
        return;
      }
      Rms.renderFoodCards(grid, items);
    } catch (e) {
      count.textContent = '';
      grid.innerHTML = '<div class="loading">Could not load the menu. ' + Rms.esc(e.message) + '</div>';
    }
  }

  chips.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cat]');
    if (!btn) return;
    activeCat = btn.dataset.cat;
    load();
  });

  // wait a moment after typing stops, then search
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { query = search.value.trim(); load(); }, 300);
  });

  load();
})();