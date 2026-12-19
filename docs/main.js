(function () {
  'use strict';

  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- Reveal on scroll ---------- */
  var revealEls = Array.prototype.slice.call(document.querySelectorAll('[data-reveal]'));
  if (reduceMotion || !('IntersectionObserver' in window)) {
    revealEls.forEach(function (el) { el.classList.add('is-in'); });
  } else {
    var revealObserver = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-in');
          revealObserver.unobserve(entry.target);
        }
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    revealEls.forEach(function (el) { revealObserver.observe(el); });
  }

  /* ---------- Vertical tabs: what is inside the backup file ---------- */
  var vtabs = Array.prototype.slice.call(document.querySelectorAll('.vtab'));
  var vpanels = Array.prototype.slice.call(document.querySelectorAll('.vpanel'));

  function showVTab(index, focus) {
    vtabs.forEach(function (tab, k) {
      var on = k === index;
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
      tab.tabIndex = on ? 0 : -1;
      var panel = vpanels[k];
      if (!panel) return;
      if (on) {
        panel.hidden = false;
        panel.classList.remove('is-enter');
        void panel.offsetWidth;
        panel.classList.add('is-enter');
      } else {
        panel.hidden = true;
        panel.classList.remove('is-enter');
      }
    });
    if (focus && vtabs[index]) vtabs[index].focus();
  }

  vtabs.forEach(function (tab, index) {
    tab.addEventListener('click', function () { showVTab(index, false); });
    tab.addEventListener('keydown', function (event) {
      var next = null;
      var count = vtabs.length;
      if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % count;
      else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index - 1 + count) % count;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = count - 1;
      if (next === null) return;
      event.preventDefault();
      showVTab(next, true);
    });
  });

  /* ---------- Restore pipeline: six steps, auto-advance with pause ---------- */
  var restoreCard = document.getElementById('restore-card');
  if (restoreCard) {
    var rsteps = Array.prototype.slice.call(restoreCard.querySelectorAll('.rstep'));
    var rdetails = Array.prototype.slice.call(restoreCard.querySelectorAll('.rdetail'));
    var rpause = document.getElementById('r-pause');
    var rstepsWrap = restoreCard.querySelector('[data-rsteps]');
    var R_DURATION = 2000;
    var rCur = 0;
    var rElapsed = 0;
    var rUserPaused = reduceMotion;
    var rInView = true;

    function rRunning() {
      return !rUserPaused && rInView && !document.hidden;
    }

    function setRStep(index) {
      rCur = index;
      rsteps.forEach(function (step, k) {
        step.classList.toggle('is-on', k === index);
        step.classList.toggle('is-done', k < index);
        if (k === index) step.setAttribute('aria-current', 'step');
        else step.removeAttribute('aria-current');
      });
      rdetails.forEach(function (detail, k) { detail.hidden = k !== index; });
      if (rstepsWrap) {
        var last = Math.max(rsteps.length - 1, 1);
        rstepsWrap.style.setProperty('--p', (index / last).toFixed(3));
      }
    }

    function setRPaused(paused) {
      rUserPaused = paused;
      if (rpause) {
        rpause.classList.toggle('is-paused', paused);
        rpause.setAttribute('aria-pressed', paused ? 'true' : 'false');
        var label = rpause.querySelector('span');
        if (label) label.textContent = paused ? 'Продолжить' : 'Пауза';
      }
    }

    rsteps.forEach(function (step, k) {
      step.addEventListener('click', function () {
        rElapsed = 0;
        setRStep(k);
        setRPaused(true);
      });
    });

    if (rpause) {
      rpause.addEventListener('click', function () {
        setRPaused(!rUserPaused);
      });
    }

    setRStep(0);
    setRPaused(rUserPaused);

    if ('IntersectionObserver' in window) {
      var rObserver = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) { rInView = entry.isIntersecting; });
      }, { threshold: 0.25 });
      rObserver.observe(restoreCard);
    }

    window.setInterval(function () {
      if (!rRunning()) return;
      rElapsed += 100;
      if (rElapsed >= R_DURATION) {
        rElapsed = 0;
        setRStep((rCur + 1) % rsteps.length);
      }
    }, 100);
  }

  /* ---------- Screenshot gallery ---------- */
  var gallery = document.querySelector('[data-gallery]');
  if (gallery) {
    var gThumbs = Array.prototype.slice.call(gallery.querySelectorAll('[role="tab"]'));
    var gSlides = Array.prototype.slice.call(gallery.querySelectorAll('.gal-slide'));
    var gCapTitle = gallery.querySelector('[data-cap-title]');
    var gCapText = gallery.querySelector('[data-cap-text]');
    var gpause = document.getElementById('g-pause');
    var G_DURATION = 6000;
    var gActive = 0;
    var gRemaining = G_DURATION;
    var gStartedAt = 0;
    var gTimer = null;
    var gUserPaused = reduceMotion;
    var gHovering = false;
    var gInView = true;

    function gFocusHeld() {
      var active = document.activeElement;
      if (!active || !gallery.contains(active) || active === gpause) return false;
      // Только фокус с клавиатуры удерживает карусель. Фокус после клика мышью
      // (:focus-visible === false) не должен навсегда останавливать автопрокрутку.
      try {
        if (typeof active.matches === 'function') return active.matches(':focus-visible');
      } catch (err) {
        // старые браузеры без :focus-visible — считаем фокус удержанием
      }
      return true;
    }

    function gBlocked() {
      return gUserPaused || gHovering || gFocusHeld() || !gInView || document.hidden;
    }

    function gSchedule() {
      if (gTimer) { window.clearTimeout(gTimer); gTimer = null; }
      var now = Date.now();
      if (gBlocked()) {
        if (gStartedAt) {
          gRemaining = Math.max(gRemaining - (now - gStartedAt), 0);
          gStartedAt = 0;
        }
        gallery.classList.add('is-paused');
        return;
      }
      gallery.classList.remove('is-paused');
      if (!gStartedAt) gStartedAt = now;
      gTimer = window.setTimeout(function () {
        gStartedAt = 0;
        gShow(gActive + 1, false);
      }, Math.max(gRemaining, 100));
    }

    function gShow(index, focusTab) {
      var count = gThumbs.length;
      if (!count) return;
      gActive = ((index % count) + count) % count;
      gThumbs.forEach(function (thumb, k) {
        var on = k === gActive;
        thumb.classList.remove('is-active');
        thumb.setAttribute('aria-selected', on ? 'true' : 'false');
        thumb.tabIndex = on ? 0 : -1;
        if (on) {
          void thumb.offsetWidth;
          thumb.classList.add('is-active');
        }
      });
      gSlides.forEach(function (slide, k) {
        var on = k === gActive;
        slide.classList.toggle('is-on', on);
        slide.setAttribute('aria-hidden', on ? 'false' : 'true');
        var alt = on && gThumbs[k] ? gThumbs[k].dataset.alt || '' : '';
        slide.alt = alt;
      });
      var current = gThumbs[gActive];
      if (current) {
        if (gCapTitle) gCapTitle.textContent = current.dataset.title || '';
        if (gCapText) gCapText.textContent = current.dataset.text || '';
        if (focusTab) current.focus();
      }
      gRemaining = G_DURATION;
      gStartedAt = 0;
      gSchedule();
    }

    function setGPaused(paused) {
      gUserPaused = paused;
      if (gpause) {
        gpause.classList.toggle('is-paused', paused);
        gpause.setAttribute('aria-pressed', paused ? 'true' : 'false');
        var label = gpause.querySelector('span');
        if (label) label.textContent = paused ? 'Продолжить' : 'Пауза';
      }
      gSchedule();
    }

    gThumbs.forEach(function (thumb, k) {
      thumb.addEventListener('click', function (event) {
        gRemaining = G_DURATION;
        gShow(k, false);
        // Клик мышью оставляет фокус на кнопке; снимаем его, чтобы после ухода
        // курсора автопрокрутка продолжилась. Клавиатурный клик (detail === 0)
        // сохраняет фокус — он удерживает карусель осознанно.
        if (event && event.detail > 0) thumb.blur();
      });
      thumb.addEventListener('keydown', function (event) {
        var next = null;
        var count = gThumbs.length;
        if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (k + 1) % count;
        else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (k - 1 + count) % count;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = count - 1;
        if (next === null) return;
        event.preventDefault();
        gRemaining = G_DURATION;
        gShow(next, true);
      });
    });

    if (gpause) {
      gpause.addEventListener('click', function () { setGPaused(!gUserPaused); });
      gpause.classList.toggle('is-paused', gUserPaused);
      gpause.setAttribute('aria-pressed', gUserPaused ? 'true' : 'false');
      var glabel = gpause.querySelector('span');
      if (glabel) glabel.textContent = gUserPaused ? 'Продолжить' : 'Пауза';
    }

    gallery.addEventListener('mouseenter', function () { gHovering = true; gSchedule(); });
    gallery.addEventListener('mouseleave', function () { gHovering = false; gSchedule(); });
    gallery.addEventListener('focusin', function () { gSchedule(); });
    gallery.addEventListener('focusout', function () {
      window.setTimeout(gSchedule, 0);
    });
    document.addEventListener('visibilitychange', function () { gSchedule(); });

    if ('IntersectionObserver' in window) {
      var gObserver = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          gInView = entry.isIntersecting;
          gSchedule();
        });
      }, { threshold: 0.25 });
      gObserver.observe(gallery);
    }

    gShow(0, false);
  }

  /* ---------- Copy SHA-256 ---------- */
  var copyBtn = document.getElementById('copy-sha');
  if (copyBtn) {
    var copyLabel = copyBtn.textContent;
    var copyReset = null;

    var fallbackCopy = function (text) {
      try {
        var area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        var ok = document.execCommand('copy');
        document.body.removeChild(area);
        return ok;
      } catch (err) {
        return false;
      }
    };

    var flashCopy = function (text) {
      copyBtn.textContent = text;
      copyBtn.classList.add('is-done');
      if (copyReset) window.clearTimeout(copyReset);
      copyReset = window.setTimeout(function () {
        copyBtn.textContent = copyLabel;
        copyBtn.classList.remove('is-done');
      }, 1800);
    };

    copyBtn.addEventListener('click', function () {
      var hash = copyBtn.dataset.copy || '';
      if (!hash) return;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(hash).then(
          function () { flashCopy('Скопировано'); },
          function () {
            if (fallbackCopy(hash)) flashCopy('Скопировано');
            else flashCopy('Выделите хеш вручную');
          }
        );
      } else if (fallbackCopy(hash)) {
        flashCopy('Скопировано');
      } else {
        flashCopy('Выделите хеш вручную');
      }
    });
  }
})();
