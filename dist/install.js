// Keep install support separate from audio startup. Never reload an active set.
(() => {
  const mode = matchMedia('(display-mode: standalone), (display-mode: minimal-ui)');
  let installed = !!navigator.standalone || mode.matches;
  let promptEvent = null;
  let pending = false;
  let sheet;

  // A custom install prompt can be used once, and only from a user gesture.
  window.addEventListener('beforeinstallprompt', event => {
    if (installed) return;
    event.preventDefault();
    promptEvent = event;
    if (sheet?.open) sheet.querySelector('[data-native]').hidden = false;
  });
  const markInstalled = () => {
    installed = true;
    promptEvent = null;
    sheet?.close();
    update();
  };
  window.addEventListener('appinstalled', markInstalled);
  mode.addEventListener?.('change', event => { if (event.matches) markInstalled(); });

  if (!document.querySelector('[data-install]')) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.install = '';
    button.textContent = 'Install';
    document.querySelector('#panel-session .section-head')?.append(button);
  }
  const controls = document.querySelectorAll('[data-install]');
  for (const button of controls) {
    button.setAttribute('aria-label', 'Install Pressure Deck');
    button.title = 'Install Pressure Deck';
    if (button.hasAttribute('data-install-icon')) {
      button.innerHTML = '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></svg>';
    }
    button.addEventListener('click', install);
  }
  function update() {
    for (const button of controls) {
      button.hidden = installed;
      button.disabled = pending;
    }
  }
  update();

  async function install() {
    if (installed || pending) return;
    if (!promptEvent && typeof navigator.install !== 'function') {
      showHelp();
      return;
    }
    sheet?.close();
    pending = true;
    update();
    try {
      if (promptEvent) {
        const event = promptEvent;
        promptEvent = null;
        const result = await event.prompt();
        const choice = result?.outcome ? result : await event.userChoice;
        if (choice?.outcome === 'accepted') markInstalled();
      } else {
        await navigator.install();
        markInstalled();
      }
    } catch (error) {
      if (error?.name !== 'AbortError') showHelp();
    } finally {
      pending = false;
      update();
    }
  }

  function showHelp() {
    const fullscreen = !!(document.fullscreenElement || document.webkitFullscreenElement);
    if (sheet) {
      sheet.querySelector('[data-native]').hidden = !promptEvent;
      sheet.querySelector('[data-fullscreen-hint]').hidden = !fullscreen;
      sheet.showModal();
      return;
    }
    const ua = navigator.userAgent;
    const appleMobile = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
    const steps = appleMobile ? [
      'Open this page in Safari and tap Share. You may need to tap More first.',
      'Choose Add to Home Screen. Turn on Open as Web App if shown, then tap Add.'
    ] : /Android/i.test(ua) ? [
      'Open this page in Chrome and tap the three dots.',
      'Choose Install app, or Add to Home screen and then Install.'
    ] : /Macintosh/.test(ua) && /Safari/.test(ua) && !/Chrome|Edg/.test(ua) ? [
      'Open this page in Safari and choose File, then Add to Dock.',
      'Confirm the name and select Add.'
    ] : [
      'Open this page in Chrome or Edge.',
      'Select the install icon in the address bar or the install option in the browser menu. Confirm Install.'
    ];
    if (typeof HTMLDialogElement === 'undefined' || !HTMLDialogElement.prototype.showModal) {
      window.alert(steps.join('\n'));
      return;
    }
    sheet = document.createElement('dialog');
    sheet.className = 'pd-install-sheet';
    sheet.setAttribute('aria-labelledby', 'install-title');
    sheet.setAttribute('aria-describedby', 'install-steps');
    sheet.innerHTML = `
      <div class="pd-install-title">
        <img src="./icon-192.png" width="42" height="42" alt="">
        <h2 id="install-title">Install Pressure Deck</h2>
      </div>
      <p data-fullscreen-hint hidden>First, close this guide and tap the corners button to leave fullscreen.</p>
      <ol id="install-steps"></ol>
      <div class="pd-install-actions">
        <button type="button" data-copy>Copy link</button>
        <button type="button" data-native hidden>Install now</button>
        <button type="button" data-dismiss autofocus>Close</button>
      </div>
      <p role="status"></p>`;
    sheet.querySelector('[data-fullscreen-hint]').hidden = !fullscreen;
    for (const text of steps) {
      const item = document.createElement('li');
      item.textContent = text;
      sheet.querySelector('ol').append(item);
    }
    const native = sheet.querySelector('[data-native]');
    native.hidden = !promptEvent;
    native.addEventListener('click', install);
    const message = sheet.querySelector('[role=status]');
    sheet.querySelector('[data-copy]').addEventListener('click', async () => {
      // Omit all query parameters, hashes and session-specific links.
      const url = new URL('./', location.href).href;
      try {
        await navigator.clipboard.writeText(url);
        message.textContent = 'Link copied.';
      } catch {
        message.textContent = url;
      }
    });
    sheet.querySelector('[data-dismiss]').addEventListener('click', () => sheet.close());
    sheet.addEventListener('close', () => { message.textContent = ''; });
    sheet.addEventListener('click', e => {
      if (e.target !== sheet) return;
      const r = sheet.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) sheet.close();
    });
    document.body.append(sheet);
    sheet.showModal();
  }

  // Local preview servers can reuse their origin across unrelated sites.
  // Never install a worker there or inside an embedded preview.
  if (isSecureContext && window.top === window && 'serviceWorker' in navigator &&
      !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) {
    const register = () => {
      // Delay the first shell download if the user immediately starts a take.
      const busy = document.querySelector('#play[aria-pressed="true"], #record[aria-pressed="true"], #mp3-record[aria-pressed="true"]');
      if (busy) {
        const observer = new MutationObserver(() => {
          observer.disconnect();
          whenIdle();
        });
        observer.observe(busy, {attributes: true, attributeFilter: ['aria-pressed']});
        return;
      }
      navigator.serviceWorker.register('./sw.js', {updateViaCache: 'none'}).catch(() => {
        // An unavailable offline cache must not interfere with the live studio.
      });
    };
    const whenIdle = () => {
      if ('requestIdleCallback' in window) requestIdleCallback(register, {timeout: 3000});
      else setTimeout(register, 250);
    };
    window.addEventListener('load', whenIdle, {once: true});
  }
})();
