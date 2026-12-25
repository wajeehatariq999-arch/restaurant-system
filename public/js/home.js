
// public/js/home.js
// Homepage functionality + Infinite Circular Featured Carousel

(async function () {
  await Rms.ready;

  const info = await Rms.getInfo();

  // Opening status, hours and weekend offer
  document.getElementById('heroStatus').textContent =
    (info.is_open ? '🟢 We are open now' : '🔴 Closed right now') +
    ' · ' + Rms.formatTime(info.open_time) +
    ' – ' + Rms.formatTime(info.close_time);

  document.getElementById('hoursText').textContent =
    Rms.formatTime(info.open_time) +
    ' – ' + Rms.formatTime(info.close_time) +
    ', every day';

  document.querySelectorAll('[data-weekend-percent]').forEach((el) => {
    el.textContent = info.weekend_discount_percent;
  });

  if (info.is_weekend && info.discount_percent_today > 0) {
    const banner = document.getElementById('weekendBanner');
    banner.textContent =
      '🎉 Weekend special! ' +
      info.discount_percent_today +
      '% OFF on all orders today';

    banner.classList.remove('hidden');
  }

  // Load categories
  const catGrid = document.getElementById('catGrid');

  try {
    const { categories } = await Rms.api('/api/menu/categories');

    catGrid.innerHTML = categories.map((c) => `
      <a class="cat-card"
         href="/menu.html?category=${encodeURIComponent(c.slug)}">
        <img loading="lazy"
             src="${Rms.esc(c.image_url)}"
             alt="${Rms.esc(c.name)}">
        <div class="cat-overlay">
          <h3>${Rms.esc(c.name)}</h3>
          <span>${c.item_count} items</span>
        </div>
      </a>
    `).join('') || '<div class="loading">No categories yet.</div>';

  } catch (e) {
    catGrid.innerHTML =
      '<div class="loading">Could not load categories. ' +
      Rms.esc(e.message) + '</div>';
  }

  // Load featured dishes
  const featuredGrid = document.getElementById('featuredGrid');
  const viewport = document.getElementById('featuredViewport');
  const prevButton = document.getElementById('featuredPrev');
  const nextButton = document.getElementById('featuredNext');
  const carousel = document.querySelector('.featured-carousel');

  function setupInfiniteCarousel() {
    const cards = () => Array.from(featuredGrid.children)
      .filter((item) => item.classList.contains('food-card'));

    let isMoving = false;
    let paused = false;

    const transitionStyle =
      'transform 480ms cubic-bezier(0.22, 0.61, 0.36, 1)';

    function getStep() {
      const firstCard = cards()[0];
      if (!firstCard) return 0;

      const cardWidth = firstCard.getBoundingClientRect().width;
      const gap = parseFloat(getComputedStyle(featuredGrid).gap) || 0;

      return cardWidth + gap;
    }

    function highlightCard() {
      const allCards = cards();
      allCards.forEach(card =>
        card.classList.remove('is-carousel-highlight')
      );

      if (!allCards.length) return;

      const visibleCount = Math.max(
        1,
        Math.round(viewport.clientWidth / getStep())
      );

      const middleIndex = Math.min(
        allCards.length - 1,
        Math.floor(visibleCount / 2)
      );

      allCards[middleIndex].classList.add('is-carousel-highlight');
    }

    function finishMovement() {
      featuredGrid.style.transition = 'none';
      featuredGrid.style.transform = 'translate3d(0, 0, 0)';

      featuredGrid.offsetHeight;

      featuredGrid.style.transition = transitionStyle;
      isMoving = false;

      highlightCard();
    }

    function moveNext() {
      if (isMoving || cards().length < 2) return;

      isMoving = true;

      const step = getStep();

      featuredGrid.style.transition = transitionStyle;
      featuredGrid.style.transform =
        `translate3d(-${step}px, 0, 0)`;

      featuredGrid.addEventListener('transitionend', function handler(event) {
        if (event.propertyName !== 'transform') return;

        featuredGrid.removeEventListener('transitionend', handler);

        // Move the first card to the end without cloning it.
        // Its original Details and Add to Cart events remain intact.
        featuredGrid.appendChild(featuredGrid.firstElementChild);

        finishMovement();
      });
    }

    function movePrevious() {
      if (isMoving || cards().length < 2) return;

      isMoving = true;

      const step = getStep();

      // Move the last card to the beginning.
      featuredGrid.style.transition = 'none';
      featuredGrid.prepend(featuredGrid.lastElementChild);

      // Set the track position so the visible cards do not jump.
      featuredGrid.style.transform =
        `translate3d(-${step}px, 0, 0)`;

      featuredGrid.offsetHeight;

      // Smoothly move to the previous card.
      featuredGrid.style.transition = transitionStyle;
      featuredGrid.style.transform = 'translate3d(0, 0, 0)';

      featuredGrid.addEventListener('transitionend', function handler(event) {
        if (event.propertyName !== 'transform') return;

        featuredGrid.removeEventListener('transitionend', handler);

        featuredGrid.style.transition = transitionStyle;
        isMoving = false;

        highlightCard();
      });
    }

    prevButton.addEventListener('click', movePrevious);
    nextButton.addEventListener('click', moveNext);

    // Pause automatic movement while the user interacts with the carousel.
    carousel.addEventListener('mouseenter', () => {
      paused = true;
    });

    carousel.addEventListener('mouseleave', () => {
      paused = false;
    });

    carousel.addEventListener('focusin', () => {
      paused = true;
    });

    carousel.addEventListener('focusout', () => {
      paused = false;
    });

    // Automatically rotate every 4.5 seconds.
    const reduceMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)'
    ).matches;

    if (!reduceMotion) {
      setInterval(() => {
        if (!paused) moveNext();
      }, 4500);
    }

    window.addEventListener('resize', highlightCard);

    highlightCard();
  }

  try {
    const { items } = await Rms.api('/api/menu/items?featured=1');

    if (items.length) {
      // Keep the existing food card function.
      Rms.renderFoodCards(featuredGrid, items);

      featuredGrid.classList.add('featured-track');

      if (items.length > 1) {
        setupInfiniteCarousel();
      } else {
        prevButton.hidden = true;
        nextButton.hidden = true;
      }

    } else {
      featuredGrid.innerHTML =
        '<div class="loading">No featured dishes yet.</div>';

      prevButton.hidden = true;
      nextButton.hidden = true;
    }

  } catch (e) {
    featuredGrid.innerHTML =
      '<div class="loading">Could not load dishes. ' +
      Rms.esc(e.message) + '</div>';

    prevButton.hidden = true;
    nextButton.hidden = true;
  }

  // Load customer reviews
  const reviewGrid = document.getElementById('reviewGrid');
  const summary = document.getElementById('ratingSummary');

  const stars = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);

  try {
    const data = await Rms.api('/api/menu/reviews');

    if (data.stats.count > 0) {
      summary.innerHTML = `
        <div>
          <strong>${data.stats.overall} / 5</strong>
          <span>Overall (${data.stats.count} reviews)</span>
        </div>
        <div>
          <strong>${data.stats.food}</strong>
          <span>Food</span>
        </div>
        <div>
          <strong>${data.stats.service}</strong>
          <span>Service</span>
        </div>
        <div>
          <strong>${data.stats.management}</strong>
          <span>Management</span>
        </div>`;
    }

    reviewGrid.innerHTML = data.reviews.map((r) => `
      <div class="review-card">
        <div class="stars">${stars(r.rating)}</div>
        <p>“${Rms.esc(r.comment)}”</p>
        <div class="who">
          ${Rms.esc(r.name)}
          <span>· ${Rms.esc(r.date)}</span>
        </div>
      </div>
    `).join('') ||
      '<div class="loading">No reviews yet. Be the first to review after your order!</div>';

  } catch (e) {
    reviewGrid.innerHTML =
      '<div class="loading">Could not load reviews.</div>';
  }

})();
