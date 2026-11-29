(function () {
  try {
    var gfLink = document.getElementById('google-fonts-stylesheet');
    if (gfLink) {
      if (gfLink.sheet) {
        gfLink.media = 'all';
      } else {
        gfLink.addEventListener('load', function () {
          gfLink.media = 'all';
        });
      }
    }

    var saved = localStorage.getItem('pulseTheme');
    var theme = saved ? saved : 'dark';
    document.documentElement.setAttribute('data-theme', theme);
    var metaTheme = document.getElementById('theme-color-meta');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#0f172a' : '#f7fafc');
    }
    var isStandalone =
      (window.matchMedia && (
        window.matchMedia('(display-mode: standalone)').matches ||
        window.matchMedia('(display-mode: window-controls-overlay)').matches ||
        window.matchMedia('(display-mode: fullscreen)').matches ||
        window.matchMedia('(display-mode: minimal-ui)').matches
      )) ||
      window.navigator.standalone === true ||
      (window.location.search && window.location.search.indexOf('pwa=1') !== -1);
    var path = window.location.pathname;
    if (isStandalone && (path === '/' || path === '/index.html')) {
      var lastLoc = localStorage.getItem('pulse_pwa_last_location');
      if (
        lastLoc &&
        lastLoc.charAt(0) === '/' &&
        lastLoc.charAt(1) !== '/' &&
        lastLoc !== '/' &&
        lastLoc !== '/index.html' &&
        lastLoc.indexOf('/error/') !== 0
      ) {
        document.documentElement.classList.add('pulse-pwa-restoring');
        setTimeout(function () {
          document.documentElement.classList.remove('pulse-pwa-restoring');
        }, 1500);
      }
    }
  } catch (e) {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
})();
