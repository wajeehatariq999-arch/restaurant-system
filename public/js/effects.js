// public/js/effects.js  (homepage animations)
(function () {
  'use strict';
  document.documentElement.classList.add('js');

  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------- reveal on scroll ----------
  function watch(selector, callback, threshold) {
    var els = document.querySelectorAll(selector);
    if (!('IntersectionObserver' in window)) { els.forEach(callback); return; }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) { callback(e.target); io.unobserve(e.target); }
      });
    }, { threshold: threshold || 0.15 });
    els.forEach(function (el) { io.observe(el); });
  }
  watch('.reveal', function (el) { el.classList.add('show'); });

  // ---------- counters ----------
  function countUp(el, target, decimals, suffix) {
    suffix = suffix || '';
    if (reduce || !target) { el.textContent = target.toFixed(decimals) + suffix; return; }
    var start = null, duration = 1600;
    function step(ts) {
      if (!start) start = ts;
      var p = Math.min((ts - start) / duration, 1);
      var eased = 1 - Math.pow(1 - p, 3);
      el.textContent = (target * eased).toFixed(decimals) + suffix;
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  // real numbers from the website's own database
  var data = { items: 0, cats: 0, rating: 0 };
  var ready = Promise.all([
    fetch('/api/menu/items').then(function (r) { return r.json(); }).then(function (d) { data.items = d.items.length; }),
    fetch('/api/menu/categories').then(function (r) { return r.json(); }).then(function (d) { data.cats = d.categories.length; }),
    fetch('/api/menu/reviews').then(function (r) { return r.json(); }).then(function (d) { data.rating = d.stats.count ? d.stats.overall : 0; })
  ]).catch(function () { /* keep zeros */ });

  watch('.big-num', function (el) {
    ready.then(function () {
      if (el.dataset.count) return countUp(el, Number(el.dataset.count), 0, el.dataset.suffix);
      var src = el.dataset.countSrc;
      if (src === 'rating') {
        if (data.rating) countUp(el, data.rating, 1, ' / 5'); else el.textContent = 'New';
      } else {
        countUp(el, data[src], 0, '+');
      }
    });
  }, 0.4);
})();