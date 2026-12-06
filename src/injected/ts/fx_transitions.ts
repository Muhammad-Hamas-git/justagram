// Page transitions for Instagram's web app.
//
// Link taps: the old page stays on screen while the new one loads, then slides
// in with a View Transition. Short loads never show a skeleton.
// Other route changes (opening a DM thread, Android Back): a short enter
// animation on the new page.
//
// Everything here is local to the page. No requests are made and nothing is
// clicked that the user did not tap.

(function () {
  // ===== Tunables =====
  // Longest time the old page is held on screen while the new one loads (ms).
  // Higher hides more skeletons but feels less responsive to a tap.
  const HOLD_MAX_MS = 350;
  // The DOM must be quiet this long before the new page counts as loaded (ms).
  const SETTLE_MS = 60;
  // How long the enter animation class stays on for non-link navigations (ms).
  // Keep it a little longer than --jg-enter-duration in pageTransitions.css.
  const ENTER_CLASS_MS = 300;
  // Meta marks loading placeholders with this attribute.
  const SKELETON = '[data-visualcompletion="loading-state"]';

  type ViewTransition = { finished: Promise<void>; skipTransition(): void };
  type StartViewTransition = (update: () => Promise<void> | void) => ViewTransition;

  const root = document.documentElement;
  const native = (document as Document & { startViewTransition?: StartViewTransition }).startViewTransition;
  const start: StartViewTransition | undefined = typeof native === 'function' ? native.bind(document) : undefined;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  let lastPath = location.pathname;
  let transitioning = false;
  let replaying = false;
  let enterTimer = 0;

  function depth(path: string): number {
    return path.split('/').filter(Boolean).length;
  }

  // Top-level tabs: Home, Explore, Reels, Messages, and profiles (/name/).
  function isTab(path: string): boolean {
    return depth(path) <= 1 || /^\/direct\/inbox\/?$/.test(path);
  }

  // Tab to tab crossfades. Going deeper slides forward, going up slides back.
  function direction(from: string, to: string): 'forward' | 'back' | 'fade' {
    if (isTab(from) && isTab(to)) return 'fade';
    const a = depth(from);
    const b = depth(to);
    if (b > a) return 'forward';
    if (b < a) return 'back';
    return 'fade';
  }

  function setDirection(kind: string | null): void {
    root.classList.remove('jg-vt-forward', 'jg-vt-back', 'jg-vt-fade');
    if (kind) root.classList.add('jg-vt-' + kind);
  }

  function skeletonOnScreen(): boolean {
    const nodes = document.querySelectorAll<HTMLElement>(SKELETON);
    for (const node of Array.from(nodes)) {
      const r = node.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight) return true;
    }
    return false;
  }

  // Resolves once the DOM has been quiet for SETTLE_MS with no skeleton in
  // view, or after HOLD_MAX_MS, whichever comes first.
  function waitForContent(): Promise<void> {
    return new Promise(resolve => {
      let quiet = 0;
      const finish = () => {
        observer.disconnect();
        clearTimeout(quiet);
        clearTimeout(cap);
        resolve();
      };
      const arm = () => {
        clearTimeout(quiet);
        quiet = window.setTimeout(() => (skeletonOnScreen() ? arm() : finish()), SETTLE_MS);
      };
      const observer = new MutationObserver(arm);
      observer.observe(document.body, { childList: true, subtree: true });
      const cap = window.setTimeout(finish, HOLD_MAX_MS);
      arm();
    });
  }

  // JustAgram's own Direct tab bar uses plain links, which reload the whole
  // page. Prefer Instagram's matching link so its router handles the swap.
  function routerLinkFor(anchor: HTMLAnchorElement): HTMLAnchorElement {
    if (!anchor.closest('#justagram-direct-nav')) return anchor;
    const href = anchor.getAttribute('href');
    if (!href) return anchor;
    for (const link of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
      if (link.getAttribute('href') === href && !link.closest('#justagram-direct-nav')) return link;
    }
    return anchor;
  }

  document.addEventListener('click', (event: MouseEvent) => {
    if (replaying || transitioning || !start || reducedMotion.matches) return;
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = event.target as Element | null;
    const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!anchor || anchor.hasAttribute('download')) return;
    if (anchor.target && anchor.target !== '_self') return;
    if (anchor.closest('#justagram-menu-overlay')) return;

    let url: URL;
    try {
      url = new URL(anchor.href, location.href);
    } catch {
      return;
    }
    if (url.origin !== location.origin || url.pathname === location.pathname) return;

    // Hold the tap until the old page is captured, then replay it on the
    // same link inside the transition.
    event.preventDefault();
    event.stopImmediatePropagation();
    transitioning = true;
    setDirection(direction(location.pathname, url.pathname));
    const link = routerLinkFor(anchor);

    let transition: ViewTransition;
    try {
      transition = start(async () => {
        replaying = true;
        try {
          link.click();
        } finally {
          replaying = false;
        }
        await waitForContent();
      });
    } catch {
      transitioning = false;
      setDirection(null);
      replaying = true;
      try { link.click(); } finally { replaying = false; }
      return;
    }
    transition.finished.finally(() => {
      transitioning = false;
      setDirection(null);
    });
  }, true);

  // Route changes that did not come from a link tap get a light enter animation.
  window.addEventListener('justagram-navigation', () => {
    const path = location.pathname;
    if (path === lastPath) return; // replaceState for scroll or query changes
    const from = lastPath;
    lastPath = path;
    if (transitioning || reducedMotion.matches) return;
    const kind = direction(from, path);
    root.classList.remove('jg-enter-forward', 'jg-enter-back', 'jg-enter-fade');
    void root.offsetWidth; // restart the animation if it was already running
    root.classList.add('jg-enter-' + kind);
    clearTimeout(enterTimer);
    enterTimer = window.setTimeout(() => {
      root.classList.remove('jg-enter-forward', 'jg-enter-back', 'jg-enter-fade');
    }, ENTER_CLASS_MS);
  });

  console.log('[JustAgram] Page transitions active' + (start ? '' : ' (no View Transitions, enter animations only)'));
})();
