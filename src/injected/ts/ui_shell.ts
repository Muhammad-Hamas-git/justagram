// Glass UI shell for JustAgram.
//
// - Floating glass tab bar (Home, Explore, Reels, Messages, Profile, Settings)
// - Tab switches slide the whole page out and the next one in
// - Swipe left/right on a tab page to move between tabs
// - Instagram's fixed headers and composers get a glass finish
// - Settings sheet: slide up to open, drag down to close
// - "Copy page structure" export for restyling work (no text, no names)
//
// Page-side only: CSS, DOM and the History API. No requests, no automated taps.

type TabId = 'home' | 'explore' | 'reels' | 'direct' | 'profile';
type Tab = { id: TabId; href: string; label: string };

(function () {
  const data = window.__JUSTAGRAM_DATA__;
  if (!data) return;

  // ===== Tunables =====
  const SLIDE_OUT_MS = 170;      // page leaving on a tab switch
  const SLIDE_IN_MS = 280;       // page arriving on a tab switch
  const SNAP_BACK_MS = 220;      // cancelled swipe returning to place
  const HOLD_MAX_MS = 400;       // longest wait for the next tab to render while off screen
  const SETTLE_MS = 60;          // DOM quiet time that counts as "rendered"
  const SWIPE_COMMIT = 0.28;     // fraction of screen width that commits a swipe
  const SWIPE_FLICK = 0.45;      // px/ms flick speed that commits a swipe
  const EDGE_GUARD = 28;         // px at each edge left to Android's back gesture
  const RUBBER_BAND = 0.22;      // resistance when there is no tab in that direction
  const EASE = 'cubic-bezier(0.65, 0, 0.35, 1)';      // ease-in-out
  const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';  // finishing a drag
  const SKELETON = '[data-visualcompletion="loading-state"]';

  const html = document.documentElement;
  html.classList.add('jg-ui');
  const w = window as Window & {
    __jgReplaying?: boolean;
    __jgShellBusy?: boolean;
    __jgTabIndex?: (path: string) => number;
    require?: (name: string) => { data?: { username?: string; profile_pic_url?: string } } | undefined;
  };

  // ---------- Instagram context ----------

  function viewer(): { username?: string; profile_pic_url?: string } | undefined {
    try {
      return w.require?.('PolarisViewer')?.data;
    } catch {
      return undefined;
    }
  }

  function username(): string | undefined {
    const name = viewer()?.username;
    return name && /^[\w.]{1,30}$/.test(name) ? name : undefined;
  }

  function norm(path: string): string {
    return path.endsWith('/') ? path : path + '/';
  }

  function tabs(): Tab[] {
    const s = data!.settings;
    const list: Tab[] = [];
    if (!s.dmOnlyMode) {
      list.push({ id: 'home', href: '/', label: 'Home' });
      if (!s.hideExplore) list.push({ id: 'explore', href: '/explore/', label: 'Explore' });
      if (!s.hideReels) list.push({ id: 'reels', href: '/reels/', label: 'Reels' });
    }
    list.push({ id: 'direct', href: '/direct/inbox/', label: 'Messages' });
    const name = username();
    if (!s.dmOnlyMode && name) list.push({ id: 'profile', href: `/${name}/`, label: 'Profile' });
    return list;
  }

  function tabFor(path: string): Tab | undefined {
    const p = norm(path);
    return tabs().find(tab =>
      tab.id === 'direct' ? p === '/direct/' || p === '/direct/inbox/' : p === tab.href);
  }

  function indexOf(list: Tab[], tab: Tab | undefined): number {
    return tab ? list.findIndex(t => t.id === tab.id) : -1;
  }

  w.__jgTabIndex = path => indexOf(tabs(), tabFor(path));

  function mountRoot(): HTMLElement | null {
    return document.querySelector<HTMLElement>('body > div[id^="mount"]') ??
      document.querySelector<HTMLElement>('body > div:not([id^="justagram"]):not([id^="jg-"])');
  }

  function skeletonOnScreen(): boolean {
    for (const node of Array.from(document.querySelectorAll<HTMLElement>(SKELETON))) {
      const r = node.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight) return true;
    }
    return false;
  }

  function waitForContent(max = HOLD_MAX_MS): Promise<void> {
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
      const cap = window.setTimeout(finish, max);
      arm();
    });
  }

  const nextFrame = () => new Promise<void>(r => requestAnimationFrame(() => r()));

  // ---------- Routing ----------

  // Navigate with Instagram's own router: click its link for that page if one
  // exists (hidden links work too), otherwise push the URL and let the router
  // pick it up from popstate. Full page load only as a last resort.
  function route(href: string): void {
    const link = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))
      .find(a => a.getAttribute('href') === href && !a.closest('#jg-tabbar, #justagram-menu-overlay'));
    if (link) {
      w.__jgReplaying = true;
      try { link.click(); } finally { w.__jgReplaying = false; }
      return;
    }
    const root = mountRoot();
    let changed = false;
    const watch = new MutationObserver(() => { changed = true; });
    if (root) watch.observe(root, { childList: true, subtree: true });
    history.pushState(history.state, '', href);
    window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
    window.setTimeout(() => {
      watch.disconnect();
      if (!changed && norm(location.pathname) === norm(href)) location.assign(href);
    }, 700);
  }

  // ---------- Page motion ----------

  function setX(el: HTMLElement, x: string, ms = 0, ease = EASE): void {
    el.style.transition = ms ? `transform ${ms}ms ${ease}` : 'none';
    el.style.transform = `translate3d(${x}, 0, 0)`;
  }

  function clearX(el: HTMLElement): void {
    el.style.transition = '';
    el.style.transform = '';
    el.style.willChange = '';
  }

  function afterTransition(el: HTMLElement, ms: number): Promise<void> {
    return new Promise(resolve => {
      const done = () => { el.removeEventListener('transitionend', done); clearTimeout(t); resolve(); };
      const t = window.setTimeout(done, ms + 60);
      el.addEventListener('transitionend', done);
    });
  }

  let busy = false;

  // dir 1: the next tab is to the right (page leaves to the left).
  async function switchTab(target: Tab, dir: 1 | -1, fromDrag = false): Promise<void> {
    const root = mountRoot();
    if (busy || !root) return;
    busy = true;
    w.__jgShellBusy = true;
    setActive(target.id);
    try {
      root.style.willChange = 'transform';
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!reduced) {
        setX(root, `${-dir * 100}vw`, fromDrag ? 160 : SLIDE_OUT_MS, fromDrag ? EASE_OUT : EASE);
        await afterTransition(root, SLIDE_OUT_MS);
      }
      route(target.href);
      await waitForContent();
      if (!reduced) {
        setX(root, `${dir * 100}vw`);
        await nextFrame();
        await nextFrame();
        setX(root, '0px', SLIDE_IN_MS, EASE);
        await afterTransition(root, SLIDE_IN_MS);
      }
    } finally {
      clearX(root);
      busy = false;
      w.__jgShellBusy = false;
      refresh();
    }
  }

  // ---------- Tab bar ----------

  const ICONS: Record<TabId | 'settings', string> = {
    home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
    explore: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5z"/>',
    reels: '<rect x="3" y="3" width="18" height="18" rx="5"/><path d="M3 8h18M8 3l3 5M14 3l3 5M10 11.5v5l4.5-2.5z"/>',
    direct: '<path d="M21 3 3 10.5l7 2.5 2.5 7z"/><path d="m10 13 5-5"/>',
    profile: '<circle cx="12" cy="8.5" r="4"/><path d="M4 21c1.5-4.5 4.5-6.5 8-6.5s6.5 2 8 6.5"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
  };

  const bar = document.createElement('nav');
  bar.id = 'jg-tabbar';
  bar.setAttribute('aria-label', 'Main navigation');
  const pill = document.createElement('div');
  pill.className = 'jg-pill';
  bar.append(pill);
  document.body.append(bar);
  let renderedKey = '';
  let active: TabId | null = null;

  function icon(id: TabId | 'settings'): string {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[id]}</svg>`;
  }

  function renderBar(): void {
    const list = tabs();
    const pic = viewer()?.profile_pic_url;
    const key = list.map(t => t.id + t.href).join('|') + (pic ? '+pic' : '');
    if (key === renderedKey) return;
    renderedKey = key;
    bar.querySelectorAll('button').forEach(b => b.remove());
    for (const tab of list) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'jg-tab';
      b.dataset.tab = tab.id;
      b.setAttribute('aria-label', tab.label);
      if (tab.id === 'profile' && pic?.startsWith('https://')) {
        const img = document.createElement('img');
        img.alt = '';
        img.src = pic;
        img.className = 'jg-avatar';
        b.append(img);
      } else {
        b.innerHTML = icon(tab.id);
      }
      bar.append(b);
    }
    const gear = document.createElement('button');
    gear.type = 'button';
    gear.className = 'jg-tab jg-tab-settings';
    gear.setAttribute('aria-label', 'JustAgram settings');
    gear.innerHTML = icon('settings');
    bar.append(gear);
    active = null;
  }

  function setActive(id: TabId | null): void {
    if (id === active) return;
    active = id;
    const btn = id ? bar.querySelector<HTMLElement>(`.jg-tab[data-tab="${id}"]`) : null;
    bar.querySelectorAll('.jg-tab').forEach(b => b.classList.toggle('jg-active', b === btn));
    if (!btn) {
      pill.style.opacity = '0';
      return;
    }
    pill.style.opacity = '1';
    pill.style.width = btn.offsetWidth + 'px';
    pill.style.transform = `translateX(${btn.offsetLeft}px)`;
  }

  bar.addEventListener('click', event => {
    const btn = (event.target as Element).closest<HTMLElement>('.jg-tab');
    if (!btn) return;
    if (btn.classList.contains('jg-tab-settings')) {
      openSheet();
      return;
    }
    const list = tabs();
    const target = list.find(t => t.id === btn.dataset.tab);
    if (!target) return;
    const current = tabFor(location.pathname);
    if (current?.id === target.id) {
      scrollToTop();
      return;
    }
    const from = indexOf(list, current);
    void switchTab(target, indexOf(list, target) >= from ? 1 : -1);
  });

  function scrollToTop(): void {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    document.querySelectorAll<HTMLElement>('[data-pagelet="IGDInboxThreadListScrollableAreaPagelet"], main').forEach(el => {
      let n: HTMLElement | null = el;
      while (n && n.scrollHeight <= n.clientHeight + 1) n = n.parentElement;
      n?.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  // ---------- Glass bars and Instagram's own nav ----------

  function fixedAncestor(el: Element | null): HTMLElement | null {
    for (let n = el as HTMLElement | null; n && n !== document.body; n = n.parentElement) {
      if (n.closest('#jg-tabbar, #justagram-menu-overlay, #justagram-profiles')) return null;
      const pos = getComputedStyle(n).position;
      if (pos === 'fixed' || pos === 'sticky') return n;
    }
    return null;
  }

  function isBar(el: HTMLElement | null): el is HTMLElement {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width >= innerWidth * 0.9 && r.height > 24 && r.height < 140;
  }

  // Probe the top and bottom of the screen instead of scanning the whole DOM.
  function markBars(): void {
    document.querySelectorAll('a[href="/direct/inbox/"], a[href="/explore/"]').forEach(a => {
      if (a.closest('#jg-tabbar')) return;
      const host = fixedAncestor(a);
      if (host && isBar(host) && host.getBoundingClientRect().bottom >= innerHeight - 4) host.classList.add('jg-ignav');
    });
    const x = innerWidth / 2;
    const top = fixedAncestor(document.elementFromPoint(x, 6));
    if (isBar(top)) top.classList.add('jg-glass', 'jg-glass-top');
    bar.style.visibility = 'hidden';
    const bottom = fixedAncestor(document.elementFromPoint(x, innerHeight - 6));
    bar.style.visibility = '';
    if (isBar(bottom) && !bottom.classList.contains('jg-ignav')) bottom.classList.add('jg-glass', 'jg-glass-bottom');
  }

  // ---------- State refresh ----------

  let keyboardOpen = false;
  if (window.visualViewport) {
    const base = { h: window.visualViewport.height };
    window.visualViewport.addEventListener('resize', () => {
      const vv = window.visualViewport!;
      if (vv.height > base.h) base.h = vv.height;
      keyboardOpen = base.h - vv.height > 150;
      refresh();
    });
  }

  function tabBarVisible(): boolean {
    return !!tabFor(location.pathname) && !!username() && !keyboardOpen && !sheetOpen();
  }

  function refresh(): void {
    renderBar();
    const show = tabBarVisible();
    html.classList.toggle('jg-tabs-visible', show);
    if (!busy) setActive(tabFor(location.pathname)?.id ?? null);
  }

  let markTimer = 0;
  function onNavigation(): void {
    refresh();
    clearTimeout(markTimer);
    void waitForContent(800).then(() => {
      markBars();
      markTimer = window.setTimeout(markBars, 1200);
    });
  }

  window.addEventListener('justagram-navigation', onNavigation);
  window.addEventListener('justagram-settings-changed', () => { renderedKey = ''; refresh(); });
  window.addEventListener('resize', () => setTimeout(() => { const a = active; active = null; setActive(a); }, 50));
  onNavigation();
  // The viewer module can load after the first paint.
  setTimeout(refresh, 1500);

  // ---------- Swipe between tabs ----------

  const BLOCKERS = 'input, textarea, select, video, ul, [contenteditable="true"], [role="slider"], [role="dialog"], [data-pagelet="story_tray"], #jg-tabbar, #justagram-menu-overlay, #justagram-profiles';

  function blocksSwipe(target: EventTarget | null): boolean {
    for (let n = target as HTMLElement | null; n && n !== document.body; n = n.parentElement) {
      if (!(n instanceof HTMLElement)) continue;
      if (n.matches(BLOCKERS)) return true;
      const ox = getComputedStyle(n).overflowX;
      if ((ox === 'auto' || ox === 'scroll') && n.scrollWidth > n.clientWidth + 2) return true;
    }
    return false;
  }

  let drag: {
    x: number; y: number; t: number; dx: number;
    axis: 'x' | 'y' | null; root: HTMLElement;
    prev?: Tab; next?: Tab;
  } | null = null;
  let lastMove = { x: 0, t: 0, v: 0 };

  document.addEventListener('touchstart', event => {
    drag = null;
    if (busy || event.touches.length !== 1 || !tabBarVisible()) return;
    const t = event.touches[0]!;
    if (t.clientX < EDGE_GUARD || t.clientX > innerWidth - EDGE_GUARD) return;
    if (blocksSwipe(event.target)) return;
    const root = mountRoot();
    if (!root) return;
    const list = tabs();
    const current = tabFor(location.pathname);
    const i = indexOf(list, current);
    if (i < 0) return;
    drag = { x: t.clientX, y: t.clientY, t: event.timeStamp, dx: 0, axis: null, root, prev: list[i - 1], next: list[i + 1] };
    lastMove = { x: t.clientX, t: event.timeStamp, v: 0 };
  }, { passive: true, capture: true });

  document.addEventListener('touchmove', event => {
    if (!drag) return;
    const t = event.touches[0]!;
    const dx = t.clientX - drag.x;
    const dy = t.clientY - drag.y;
    if (!drag.axis) {
      if (Math.hypot(dx, dy) < 10) return;
      drag.axis = Math.abs(dx) > Math.abs(dy) * 1.3 ? 'x' : 'y';
      if (drag.axis === 'y') { drag = null; return; }
      drag.root.style.willChange = 'transform';
      html.classList.add('jg-dragging');
    }
    event.preventDefault();
    const neighbor = dx < 0 ? drag.next : drag.prev;
    drag.dx = neighbor ? dx : dx * RUBBER_BAND;
    setX(drag.root, `${drag.dx}px`);
    const dt = event.timeStamp - lastMove.t;
    if (dt > 0) lastMove = { x: t.clientX, t: event.timeStamp, v: (t.clientX - lastMove.x) / dt };
  }, { passive: false, capture: true });

  function endDrag(): void {
    const d = drag;
    drag = null;
    if (!d || d.axis !== 'x') return;
    html.classList.remove('jg-dragging');
    const target = d.dx < 0 ? d.next : d.prev;
    const far = Math.abs(d.dx) > innerWidth * SWIPE_COMMIT;
    const flick = Math.abs(lastMove.v) > SWIPE_FLICK && Math.sign(lastMove.v) === Math.sign(d.dx) && Math.abs(d.dx) > 40;
    if (target && (far || flick)) {
      void switchTab(target, d.dx < 0 ? 1 : -1, true);
      return;
    }
    setX(d.root, '0px', SNAP_BACK_MS, EASE_OUT);
    void afterTransition(d.root, SNAP_BACK_MS).then(() => { if (!busy) clearX(d.root); });
  }
  document.addEventListener('touchend', endDrag, { capture: true });
  document.addEventListener('touchcancel', endDrag, { capture: true });

  // ---------- Settings sheet ----------

  function overlay(): HTMLElement | null {
    return document.getElementById('justagram-menu-overlay');
  }

  function sheetOpen(): boolean {
    const o = overlay();
    return !!o && o.style.display === 'flex';
  }

  function openSheet(): void {
    const o = overlay();
    if (o) {
      o.classList.remove('jg-closing');
      o.style.display = 'flex';
      refresh();
      return;
    }
    document.getElementById('justagram-menu-btn')?.click();
  }

  // app_menu closes by setting display:none. Animate first, then let it.
  new MutationObserver(() => refresh()).observe(document.body, { childList: true });
  function watchOverlay(): void {
    const o = overlay();
    if (!o || o.dataset.jgWatched) return;
    o.dataset.jgWatched = '1';
    new MutationObserver(() => refresh()).observe(o, { attributes: true, attributeFilter: ['style'] });
  }
  watchOverlay();
  setTimeout(watchOverlay, 500);

  function closeSheetAnimated(): void {
    const o = overlay();
    if (!o || !sheetOpen()) return;
    o.classList.add('jg-closing');
    window.setTimeout(() => {
      document.getElementById('justagram-close-btn')?.click();
      o.classList.remove('jg-closing');
      const sheet = document.getElementById('justagram-menu');
      if (sheet) { sheet.style.transform = ''; sheet.style.transition = ''; }
    }, 240);
  }

  // Tapping the dim area or the close button animates the sheet away.
  document.addEventListener('click', (event: MouseEvent) => {
    const o = overlay();
    if (!o || !sheetOpen() || o.classList.contains('jg-closing')) return;
    const target = event.target as Element;
    if (target === o || target.closest('#justagram-close-btn')) {
      if (event.detail === 0) return; // our own programmatic close
      event.preventDefault();
      event.stopImmediatePropagation();
      closeSheetAnimated();
    }
  }, true);

  // Drag the sheet down to close it.
  let sheetDrag: { y: number; t: number; dy: number; sheet: HTMLElement; active: boolean } | null = null;
  document.addEventListener('touchstart', event => {
    sheetDrag = null;
    const sheet = (event.target as Element).closest?.('#justagram-menu') as HTMLElement | null;
    const onHandle = !!(event.target as Element).closest('.jg-sheet-top');
    if (!sheet || !sheetOpen() || (sheet.scrollTop > 0 && !onHandle)) return;
    if ((event.target as Element).closest('input, button:not(#justagram-close-btn), dialog')) return;
    sheetDrag = { y: event.touches[0]!.clientY, t: event.timeStamp, dy: 0, sheet, active: false };
  }, { passive: true, capture: true });
  document.addEventListener('touchmove', event => {
    if (!sheetDrag) return;
    const dy = event.touches[0]!.clientY - sheetDrag.y;
    if (!sheetDrag.active) {
      if (dy < 8) { if (dy < -4) sheetDrag = null; return; }
      sheetDrag.active = true;
    }
    event.preventDefault();
    sheetDrag.dy = Math.max(0, dy);
    sheetDrag.sheet.style.transition = 'none';
    sheetDrag.sheet.style.transform = `translate3d(0, ${sheetDrag.dy}px, 0)`;
  }, { passive: false, capture: true });
  document.addEventListener('touchend', event => {
    const d = sheetDrag;
    sheetDrag = null;
    if (!d?.active) return;
    const v = d.dy / Math.max(1, event.timeStamp - d.t);
    if (d.dy > 110 || (v > 0.5 && d.dy > 40)) {
      d.sheet.style.transition = `transform 220ms ${EASE_OUT}`;
      d.sheet.style.transform = 'translate3d(0, 100%, 0)';
      closeSheetAnimated();
    } else {
      d.sheet.style.transition = `transform 220ms ${EASE_OUT}`;
      d.sheet.style.transform = '';
    }
  }, { capture: true });

  // ---------- Page structure export ----------

  const KEEP_LABELS = /^(home|search|explore|reels|messages|direct|new message|profile|settings|back|close|more|more options|like|unlike|comment|share|send|save|audio call|video call|conversation information|voice clip|add photo or video|choose an emoji|choose a gif or sticker|notifications|create|new post|options|menu|info|reply|react|unsend|edit|copy|forward|report)$/i;

  function exportStructure(): string {
    const lines: string[] = [`path: ${location.pathname.replace(/\/[\w.-]{6,}\//g, '/:id/')}`, `viewport: ${innerWidth}x${innerHeight}`];
    const budget = { n: 0 };
    function describe(el: Element): string {
      let s = el.tagName.toLowerCase();
      if (el.id && !/\d{3,}/.test(el.id)) s += '#' + el.id;
      const role = el.getAttribute('role');
      if (role) s += `[role=${role}]`;
      const label = el.getAttribute('aria-label');
      if (label) s += `[aria-label=${KEEP_LABELS.test(label.trim()) ? label.trim() : '…'}]`;
      for (const a of ['data-pagelet', 'data-visualcompletion', 'data-testid', 'type', 'placeholder']) {
        const v = el.getAttribute(a);
        if (v && (a !== 'placeholder' || KEEP_LABELS.test(v))) s += `[${a}=${v}]`;
      }
      const href = el.getAttribute('href');
      if (href) s += `[href=${href.replace(/^\/[\w.]+\/$/, '/:user/').replace(/\/t\/\d+/, '/t/:id').replace(/\/(p|reel)\/[\w-]+/, '/$1/:id')}]`;
      const style = el.getAttribute('style');
      const vars = style?.match(/--[\w-]+/g);
      if (vars) s += `{${Array.from(new Set(vars)).join(' ')}}`;
      const cs = getComputedStyle(el);
      if (cs.position === 'fixed' || cs.position === 'sticky') s += ` @${cs.position}`;
      if (cs.display === 'none') s += ' (hidden)';
      const r = el.getBoundingClientRect();
      if (r.width && r.height) s += ` ${Math.round(r.width)}x${Math.round(r.height)}`;
      return s;
    }
    function shape(el: Element): string {
      return el.tagName + '/' + Array.from(el.children).map(c => c.tagName).join(',');
    }
    function walk(el: Element, depth: number): void {
      if (budget.n++ > 6000 || depth > 60) return;
      if (el.matches('script, style, link, meta, noscript, svg *, #jg-tabbar, #justagram-menu-overlay, #justagram-profiles')) return;
      lines.push('  '.repeat(depth) + describe(el));
      if (el.tagName === 'svg') return;
      // Collapse long runs of same-shaped siblings, e.g. message rows.
      const kids = Array.from(el.children);
      let i = 0;
      while (i < kids.length) {
        const k = kids[i]!;
        walk(k, depth + 1);
        let j = i + 1;
        while (j < kids.length && shape(kids[j]!) === shape(k)) j++;
        if (j - i > 3) {
          walk(kids[i + 1]!, depth + 1);
          lines.push('  '.repeat(depth + 1) + `… ${j - i - 2} more like this`);
          i = j;
        } else {
          i++;
        }
      }
    }
    walk(document.body, 0);
    return lines.join('\n');
  }

  function copyText(text: string): boolean {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
    document.body.append(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    return ok;
  }

  document.addEventListener('click', event => {
    const btn = (event.target as Element).closest?.('#jg-export-structure') as HTMLButtonElement | null;
    if (!btn) return;
    const label = btn.textContent;
    const text = exportStructure();
    const ok = copyText(text);
    if (!ok) navigator.clipboard?.writeText(text).catch(() => {});
    btn.textContent = ok ? 'Copied. Paste it to Claude.' : 'Copy failed';
    setTimeout(() => { btn.textContent = label; }, 2500);
  });

  console.log('[JustAgram] Glass shell active');
})();
