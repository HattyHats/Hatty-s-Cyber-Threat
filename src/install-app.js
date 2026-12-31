/* Chrome/Edge install prompt and clear instructions for other browsers.
   Never auto-prompt or navigate a user away from an active report.
   The service worker only supplies a truthful offline navigation screen. */
(function () {
  'use strict';
  const button = document.getElementById('install-app');
  const dialog = document.getElementById('install-dialog');
  const help = document.getElementById('install-help');
  if (!button || !dialog || !help) return;

  let deferredPrompt = null;
  let installed = false;
  let prompting = false;
  const standalone = window.matchMedia('(display-mode: standalone)');
  function inApp() {
    return installed || standalone.matches || navigator.standalone === true;
  }
  function renderButton() {
    button.hidden = inApp();
    button.disabled = prompting;
  }

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    if (inApp()) return;
    deferredPrompt = event;
    renderButton();
  });
  window.addEventListener('appinstalled', () => {
    installed = true;
    deferredPrompt = null;
    if (dialog.open) dialog.close();
    renderButton();
  });
  standalone.addEventListener?.('change', renderButton);

  function showHelp() {
    const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent)
      || (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
    const android = /Android/i.test(navigator.userAgent);
    help.textContent = ios
      ? 'In Safari, tap Share, then Add to Home Screen. If your current browser does not offer installation, open this page in Safari first.'
      : android
        ? 'Open the Chrome menu (⋮), then choose Install app or Add to Home screen. If that option is unavailable, you can keep using the website.'
        : 'In Chrome or Edge, open the browser menu and look for Install app, or use the install icon in the address bar when it appears. Chrome may list it under Cast, save, and share. If your browser does not offer installation, the website still works normally.';
    if (typeof dialog.showModal === 'function' && !dialog.open) dialog.showModal();
  }

  button.addEventListener('click', async () => {
    if (prompting || inApp()) return;
    if (!deferredPrompt) {
      showHelp();
      return;
    }
    const prompt = deferredPrompt;
    deferredPrompt = null; // A native prompt event can be used only once.
    prompting = true;
    renderButton();
    try {
      await prompt.prompt();
      const choice = await prompt.userChoice;
      // The appinstalled event or standalone mode confirms installation.
      // A dismissed prompt leaves installation guidance available.
      if (choice?.outcome === 'accepted') button.blur();
    } catch {
      showHelp();
    } finally {
      prompting = false;
      renderButton();
    }
  });
  dialog.addEventListener('close', () => {
    if (!button.hidden) button.focus();
  });

  renderButton();
  if ('serviceWorker' in navigator && window.isSecureContext) {
    const register = () => navigator.serviceWorker.register('./sw.js', {
      scope: './',
      updateViaCache: 'none'
    }).catch(error => console.warn('[ThreatSphere] App installation worker unavailable:', error));
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });
  }
})();
