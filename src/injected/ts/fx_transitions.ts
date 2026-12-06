// Page transitions for links and DM threads.
//
// Tab switches are handled by ui_shell.ts. This file covers everything else:
// - Link taps: the old page stays on screen while the new one loads, then the
//   pages slide with a View Transition (forward, back, or by tab order).
// - DM inbox rows: same slide when a conversation opens.
// - Other route changes (Android Back, buttons): the new page slides in.
//
// Page-side only. Nothing is clicked that the user did not tap.

(function () {
  // ===== Tunables (durations and curves live in pageTransitions.css) =====
  const HOLD_MAX_MS = 350;   // longest the old page is held while the new one loads
  const SETTLE_MS = 60;      // DOM quiet time that counts as loaded
  const NAV_CHECK_MS = 60;   // how long a tapped row has to change the URL
  const ENTER_CLASS_MS = 340; // keep above --jg-enter-duration
  const SKELETON = '[data-visualcompletion="loading-state"]';

  type Dir = 'forward' | 'back';
  type ViewTransition = { finished: Promise<void>; skipTransition(): void };
  type StartViewTransition = (update: () => Promise<void> | void) => ViewTransition;

  const w = window as Window & {
    __jgReplaying?: boolean;
    __jgShellBusy?: boolean;
    __jgTabIndex?: (path: string) => number;
  };
  const root = document.documentElement;
  const native = (document as Document & { startViewTransition?: StartViewTransition }).startViewTransition;
  const start: StartViewTransition | undefined = typeof native === 'function' ? native.bind(document) : undefined;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  let lastPath = location.pathname;
  let transitioning = false;
  let enterTimer = 0;

  function depth(path: string): number {
    return path.split('/').filter(Boolean).length;
  }

  function direction(from: string, to: string): Dir {
    const a = w.__jgTabIndex?.(from) ?? -1;
    const b = w.__jgTabIndex?.(to) ?? -1;
    if (a >= 0 && b >= 0) return b >= a ? 'forward' : 'back';
    if (b >= 0 && a < 0) return 'back';     // deep page -> a tab
    if (a >= 0 && b < 0) return 'forward';  // a tab -> deep page
    return depth(to) >= depth(from) ? 'forward' : 'back';
  }

  function setDirection(kind: Dir | null): void {
    root.classList.remove('jg-vt-forward', 'jg-vt-back');
    if (kind) root.classList.add('jg-vt-' + kind);
  }

  function skeletonOnScreen(): boolean {
    for (const node of Array.from(document.querySelectorAll<HTMLElement>(SKELETON))) {
      const r = node.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight) return true;
    }
    return false;
  }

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

  function replay(el: HTMLElement): void {
    w.__jgReplaying = true;
    try { el.click(); } finally { w.__jgReplaying = false; }
  }

  // Capture the current page, replay the tap, hold until the next page is
  // ready, then slide. If the tap did not navigate, drop the transition.
  function slide(el: HTMLElement, dir: Dir | null, mustNavigate: boolean): void {
    transitioning = true;
    setDirection(dir ?? 'forward');
    const before = location.pathname;
    let transition: ViewTransition;
    try {
      transition = start!(async () => {
        replay(el);
        if (mustNavigate) {
          await new Promise(r => setTimeout(r, NAV_CHECK_MS));
          if (location.pathname === before) {
            transition.skipTransition();
            return;
          }
        }
        if (!dir) setDirection(direction(before, location.pathname));
        await waitForContent();
      });
    } catch {
      transitioning = false;
      setDirection(null);
      replay(el);
      return;
    }
    transition.finished.finally(() => {
      transitioning = false;
      setDirection(null);
      lastPath = location.pathname;
    });
  }

  // DM inbox rows: wide, avatar-sized, clickable elements on the inbox page.
  function inboxRow(target: Element): HTMLElement | null {
    if (!/^\/direct(\/inbox)?\/?$/.test(location.pathname)) return null;
    const el = target.closest<HTMLElement>('[role="button"], [role="link"], a[href^="/direct/t/"]');
    if (!el || el.closest('#jg-tabbar, #justagram-menu-overlay')) return null;
    const r = el.getBoundingClientRect();
    if (r.width < innerWidth * 0.6 || r.height < 48 || r.height > 140) return null;
    return el.querySelector('img') ? el : null;
  }

  document.addEventListener('click', (event: MouseEvent) => {
    if (w.__jgReplaying || w.__jgShellBusy || transitioning || !start || reducedMotion.matches) return;
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = event.target as Element | null;
    if (!target?.closest) return;

    const anchor = target.closest('a[href]') as HTMLAnchorElement | null;
    if (anchor && !anchor.closest('#justagram-menu-overlay, #jg-tabbar') && !anchor.hasAttribute('download') &&
        (!anchor.target || anchor.target === '_self')) {
      let url: URL | null = null;
      try { url = new URL(anchor.href, location.href); } catch { url = null; }
      if (url && url.origin === location.origin && url.pathname !== location.pathname) {
        event.preventDefault();
        event.stopImmediatePropagation();
        slide(anchor, direction(location.pathname, url.pathname), false);
        return;
      }
    }

    const row = inboxRow(target);
    if (row && !anchor) {
      event.preventDefault();
      event.stopImmediatePropagation();
      slide(row, 'forward', true);
    }
  }, true);

  // Everything else (Android Back, Instagram's own buttons) slides in.
  window.addEventListener('justagram-navigation', () => {
    const path = location.pathname;
    if (path === lastPath) return;
    const from = lastPath;
    lastPath = path;
    if (transitioning || w.__jgShellBusy || reducedMotion.matches) return;
    root.classList.remove('jg-enter-forward', 'jg-enter-back');
    void root.offsetWidth;
    root.classList.add('jg-enter-' + direction(from, path));
    clearTimeout(enterTimer);
    enterTimer = window.setTimeout(() => {
      root.classList.remove('jg-enter-forward', 'jg-enter-back');
    }, ENTER_CLASS_MS);
  });

  console.log('[JustAgram] Page transitions active' + (start ? '' : ' (enter animations only)'));
})();
