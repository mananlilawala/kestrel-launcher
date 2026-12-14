/* ==========================================================================
   Kestrel landing page — app.js
   Interactive sample launcher, mobile nav, scroll progress, reveals.
   ========================================================================== */

(function () {
  'use strict';

  const html = document.documentElement;
  const body = document.body;

  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const motionOK = !prefersReducedMotion.matches;

  // ------------------------------------------------------------------
  // 1. Mobile nav toggle + scroll lock + close on link / Escape
  // ------------------------------------------------------------------

  const menuBtn = document.querySelector('.menu-btn');
  const mobileMenu = document.getElementById('mobileMenu');

  function openMenu() {
    mobileMenu.classList.add('is-open');
    menuBtn.setAttribute('aria-expanded', 'true');
    body.classList.add('menu-open');
  }

  function closeMenu() {
    mobileMenu.classList.remove('is-open');
    menuBtn.setAttribute('aria-expanded', 'false');
    body.classList.remove('menu-open');
  }

  function toggleMenu() {
    if (mobileMenu.classList.contains('is-open')) closeMenu();
    else openMenu();
  }

  if (menuBtn && mobileMenu) {
    menuBtn.addEventListener('click', toggleMenu);

    mobileMenu.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', closeMenu);
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && mobileMenu.classList.contains('is-open')) {
        closeMenu();
      }
    });
  }

  // ------------------------------------------------------------------
  // 2. Scroll progress bar (--p on #pageProgress)
  // ------------------------------------------------------------------

  const pageProgress = document.getElementById('pageProgress');

  function updateScrollProgress() {
    if (!pageProgress) return;
    const scrollTop = html.scrollTop || body.scrollTop;
    const maxScroll = html.scrollHeight - html.clientHeight;
    const pct = maxScroll > 0 ? (scrollTop / maxScroll) * 100 : 0;
    pageProgress.style.setProperty('--p', `${Math.round(pct * 100) / 100}%`);
  }

  if (pageProgress) {
    window.addEventListener('scroll', updateScrollProgress, { passive: true });
    updateScrollProgress();
  }

  // ------------------------------------------------------------------
  // 3. IntersectionObserver reveals (add .is-in)
  // ------------------------------------------------------------------

  const revealObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-in');
          revealObserver.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.08, rootMargin: '0px 0px -12% 0px' }
  );

  document.querySelectorAll('[data-reveal]').forEach((el) => {
    revealObserver.observe(el);
  });

  // ------------------------------------------------------------------
  // 4. Launcher tabs (ARIA: aria-selected, tabindex, hidden panels)
  // ------------------------------------------------------------------

  const tabs = document.querySelectorAll('.side-tab');
  const panels = document.querySelectorAll('.demo-panel');

  function showTab(tabId) {
    tabs.forEach((tab) => {
      const active = tab.id === tabId;
      tab.setAttribute('aria-selected', String(active));
      tab.setAttribute('tabindex', active ? '0' : '-1');
      tab.classList.toggle('is-active', active);
    });

    panels.forEach((panel) => {
      const active = panel.id === `panel-${tabId}`;
      panel.hidden = !active;
      panel.classList.toggle('is-active', active);
      panel.tabIndex = active ? 0 : -1;
    });
  }

  if (tabs.length) {
    tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        showTab(tab.dataset.tab);
      });

      tab.addEventListener('keydown', (event) => {
        const index = Array.from(tabs).indexOf(tab);
        if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
          event.preventDefault();
          tabs[(index + 1) % tabs.length].focus();
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
          event.preventDefault();
          tabs[(index - 1 + tabs.length) % tabs.length].focus();
        }
      });
    });

    showTab(tabs[0].dataset.tab);
  }

  // ------------------------------------------------------------------
  // 5. Game search / filter + spotlight sync
  // ------------------------------------------------------------------

  const demoSearch = document.getElementById('demoSearch');
  const demoGrid = document.getElementById('demoGrid');
  const demoCards = document.querySelectorAll('.demo-card');
  const demoEmpty = document.querySelector('.demo-empty');

  const spotArt = document.getElementById('spotArt');
  const spotTitle = document.getElementById('spotTitle');
  const spotMeta = document.getElementById('spotMeta');
  const spotKicker = document.getElementById('spotKicker');
  const spotProgress = document.getElementById('spotProgress');
  const spotLast = document.getElementById('spotLast');
  const shelfCount = document.getElementById('shelfCount');

  const demoLaunch = document.getElementById('demoLaunch');
  const toast = document.getElementById('toast');
  const toastCopy = document.getElementById('toastCopy');

  let selectedCard = demoCards[0] || null;

  function syncSpotlight(card) {
    if (!card) return;
    selectedCard = card;

    demoCards.forEach((c) => c.classList.remove('is-active'));
    card.classList.add('is-active');

    const img = card.querySelector('img');
    if (spotArt && img) spotArt.src = img.src;
    if (spotTitle) spotTitle.textContent = card.dataset.title || '';
    if (spotKicker) spotKicker.textContent = card.dataset.kicker || 'Continue playing';
    if (spotMeta) {
      spotMeta.textContent =
        `${card.dataset.store || ''} · ${card.dataset.hours || ''} hours · ${card.dataset.ach || ''} achievements`;
    }
    if (spotProgress) spotProgress.style.width = '100%';
    if (spotLast) spotLast.textContent = card.dataset.last || '';
  }

  function filterGames(query) {
    const q = (query || '').toLowerCase().trim();
    let visible = 0;

    demoCards.forEach((card) => {
      const title = (card.dataset.title || '').toLowerCase();
      const store = (card.dataset.store || '').toLowerCase();
      const kicker = (card.dataset.kicker || '').toLowerCase();
      const match = q === '' || title.includes(q) || store.includes(q) || kicker.includes(q);

      card.classList.toggle('is-filtered', !match);
      if (match) visible += 1;
    });

    if (demoEmpty) {
      demoEmpty.classList.toggle('is-on', visible === 0 && q !== '');
    }

    if (demoGrid) {
      demoGrid.style.setProperty('--visible', String(visible));
    }

    return visible;
  }

  if (demoGrid && demoCards.length) {
    syncSpotlight(demoCards[0]);

    demoCards.forEach((card) => {
      card.addEventListener('click', () => {
        syncSpotlight(card);
      });
    });
  }

  if (shelfCount && demoCards.length) {
    shelfCount.textContent = String(demoCards.length);
  }

  if (demoSearch) {
    demoSearch.addEventListener('input', (event) => {
      filterGames(event.target.value);
    });
  }

  // ------------------------------------------------------------------
  // 6. Demo launch toast
  // ------------------------------------------------------------------

  function showLaunchToast() {
    if (!toast || !toastCopy) return;
    const title = selectedCard ? selectedCard.dataset.title : 'the game';
    toastCopy.textContent = `Launching ${title} (sample).`;
    toast.classList.add('is-on');
    setTimeout(() => {
      toast.classList.remove('is-on');
    }, 3500);
  }

  if (demoLaunch) {
    demoLaunch.addEventListener('click', showLaunchToast);
  }

  // ------------------------------------------------------------------
  // 7. Ctrl+K focus #demoSearch
  // ------------------------------------------------------------------

  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (demoSearch) {
        demoSearch.focus();
        demoSearch.select();
      }
    }
  });

  // ------------------------------------------------------------------
  // 8. Stream speed ticker near #streamSpeed
  // ------------------------------------------------------------------

  const streamSpeed = document.getElementById('streamSpeed');
  if (streamSpeed && motionOK) {
    let speed = 0;
    function tickStreamSpeed() {
      speed = Math.max(0, Math.min(520, speed + (Math.random() - 0.5) * 14));
      streamSpeed.textContent = `${Math.round(speed)} MB/s`;
      requestAnimationFrame(tickStreamSpeed);
    }
    requestAnimationFrame(tickStreamSpeed);
  }

  // ------------------------------------------------------------------
  // 9. Active nav highlighting via data-nav (scroll position)
  // ------------------------------------------------------------------

  const navLinks = document.querySelectorAll('.desktop-nav a, .mobile-menu nav a');

  function highlightNav() {
    const scrollPos = html.scrollTop || body.scrollTop;
    let currentHref = null;

    for (const link of navLinks) {
      const href = link.getAttribute('href');
      if (!href || !href.startsWith('#')) continue;
      const section = document.querySelector(href);
      if (section && section.offsetTop <= scrollPos + 140) {
        currentHref = href;
      }
    }

    navLinks.forEach((link) => {
      const isCurrent = link.getAttribute('href') === currentHref;
      link.classList.toggle('is-current', isCurrent);
    });
  }

  if (navLinks.length) {
    window.addEventListener('scroll', highlightNav, { passive: true });
    highlightNav();
  }

  // ------------------------------------------------------------------
  // Init
  // ------------------------------------------------------------------

  updateScrollProgress();
})();
