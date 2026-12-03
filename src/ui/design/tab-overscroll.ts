/**
 * Adaptive bottom overscroll and close-jump suppression for the vertical tab rail.
 *
 * - Keeps overscroll at 0 while all tabs + "+ New tab" fit the viewport.
 * - Adds comfortable bottom breathing room below "+ New tab" once tabs overflow.
 * - While closing tabs with the pointer in the rail, temporarily compensates for
 *   the removed tab's height and suppresses involuntary upward jumps so the list
 *   stays steady underneath the cursor.
 */
export function observeTabOverscroll(shell: HTMLElement, tabs: HTMLElement, list: HTMLElement): () => void {
  let pointerInside = false;
  let closeGuardUntil = 0;
  let lockedScrollTop: number | null = null;
  let holdOverscroll = 0;
  let appliedOverscroll = -1;
  let prevContentHeight = 0;
  let prevScrollTop = list.scrollTop;
  let settleFrame = 0;
  let updateFrame = 0;
  let disposed = false;

  const isVertical = () => shell.classList.contains('vertical');
  const overscrollNode = () => list.querySelector<HTMLElement>('.tab-list-overscroll');

  const measureContentHeight = (): number => {
    const node = overscrollNode();
    if (!node) return list.scrollHeight;
    // offsetTop of the trailing overscroll spacer equals the exact height of
    // pinned tabs + regular tabs + "+ New tab" + top/inter-item spacing.
    return node.offsetTop > 0 ? node.offsetTop : Math.max(0, list.scrollHeight - node.offsetHeight);
  };

  const computeBase = (contentHeight: number, viewHeight: number): number => {
    if (!isVertical() || viewHeight <= 0 || contentHeight <= viewHeight) return 0;
    return Math.min(240, Math.max(96, Math.round(viewHeight * 0.32)));
  };

  const applyOverscroll = (px: number) => {
    const rounded = Math.max(0, Math.round(px));
    if (rounded === appliedOverscroll) return;
    appliedOverscroll = rounded;
    list.style.setProperty('--tab-overscroll', `${rounded}px`);
  };

  const cancelSettle = () => {
    if (settleFrame) {
      cancelAnimationFrame(settleFrame);
      settleFrame = 0;
    }
  };

  const sync = (allowCompensation = false) => {
    if (disposed) return;
    if (!isVertical()) {
      cancelSettle();
      holdOverscroll = 0;
      lockedScrollTop = null;
      applyOverscroll(0);
      prevContentHeight = 0;
      prevScrollTop = 0;
      return;
    }

    const viewHeight = list.clientHeight;
    const contentHeight = measureContentHeight();
    const base = computeBase(contentHeight, viewHeight);
    const now = performance.now();
    const inCloseGuard = now < closeGuardUntil;
    const targetScroll = lockedScrollTop !== null && inCloseGuard ? lockedScrollTop : prevScrollTop;

    if (allowCompensation && prevContentHeight > contentHeight && targetScroll > 0 && (pointerInside || inCloseGuard)) {
      cancelSettle();
      // Keep the scroll container tall enough that scrollTop does not clamp upward.
      const needed = Math.max(0, Math.ceil(targetScroll + viewHeight - contentHeight));
      holdOverscroll = Math.max(holdOverscroll, needed);
    }

    const desired = Math.max(base, holdOverscroll);
    applyOverscroll(desired);

    if (inCloseGuard && lockedScrollTop !== null) {
      const maxScroll = Math.max(0, contentHeight + desired - viewHeight);
      const clamped = Math.min(lockedScrollTop, maxScroll);
      if (Math.abs(list.scrollTop - clamped) > 0.5) {
        list.scrollTop = clamped;
      }
      prevScrollTop = list.scrollTop;
    } else {
      prevScrollTop = list.scrollTop;
    }
    prevContentHeight = contentHeight;
  };

  const scheduleSync = () => {
    if (disposed || updateFrame) return;
    updateFrame = requestAnimationFrame(() => {
      updateFrame = 0;
      sync(false);
    });
  };

  const releaseHoldSmoothly = () => {
    cancelSettle();
    if (!isVertical() || holdOverscroll <= 0) {
      holdOverscroll = 0;
      sync(false);
      return;
    }
    const viewHeight = list.clientHeight;
    const contentHeight = measureContentHeight();
    const base = computeBase(contentHeight, viewHeight);
    const maxWithBase = Math.max(0, contentHeight + base - viewHeight);
    // If current scrollTop already fits within base overscroll, drop hold immediately with 0 visual shift.
    if (list.scrollTop <= maxWithBase + 1) {
      holdOverscroll = 0;
      applyOverscroll(base);
      prevScrollTop = list.scrollTop;
      return;
    }
    const startHold = holdOverscroll;
    const startTime = performance.now();
    const duration = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180;
    const step = (now: number) => {
      if (disposed || pointerInside) {
        settleFrame = 0;
        return;
      }
      const t = duration > 0 ? Math.min(1, (now - startTime) / duration) : 1;
      const eased = 1 - Math.pow(1 - t, 3);
      holdOverscroll = startHold + (base - startHold) * eased;
      applyOverscroll(Math.max(base, holdOverscroll));
      prevScrollTop = list.scrollTop;
      if (t < 1) {
        settleFrame = requestAnimationFrame(step);
      } else {
        settleFrame = 0;
        holdOverscroll = 0;
        applyOverscroll(base);
        prevScrollTop = list.scrollTop;
      }
    };
    settleFrame = requestAnimationFrame(step);
  };

  const onPointerEnter = () => {
    pointerInside = true;
    cancelSettle();
  };

  const onPointerLeave = () => {
    pointerInside = false;
    closeGuardUntil = 0;
    lockedScrollTop = null;
    releaseHoldSmoothly();
  };

  const markCloseIntent = () => {
    if (!isVertical()) return;
    closeGuardUntil = performance.now() + 450;
    lockedScrollTop = list.scrollTop;
    prevScrollTop = list.scrollTop;
    prevContentHeight = measureContentHeight();
    cancelSettle();
  };

  const onPointerDown = (event: PointerEvent) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target.closest('.close-tab') || (event.button === 1 && target.closest('.tab'))) {
      markCloseIntent();
    } else if (target.closest('[role="tab"], .haz-scroll-track')) {
      // Explicit tab switch or scrollbar drag should cancel any close guard immediately.
      closeGuardUntil = 0;
      lockedScrollTop = null;
    }
  };

  const onWheel = () => {
    // User is actively scrolling: release close lock and trim any unused hold above current scrollTop.
    closeGuardUntil = 0;
    lockedScrollTop = null;
    cancelSettle();
  };

  const onScroll = () => {
    if (disposed || !isVertical()) return;
    const now = performance.now();
    // If an involuntary auto-reveal fires right after closing a tab with the pointer,
    // keep the user's scroll position steady instead of yanking them upward.
    if (now < closeGuardUntil && lockedScrollTop !== null && list.dataset.scrollAnimating === 'true') {
      if (Math.abs(list.scrollTop - lockedScrollTop) > 0.5) {
        list.scrollTop = lockedScrollTop;
        return;
      }
    }
    prevScrollTop = list.scrollTop;
    if (holdOverscroll > 0 && !settleFrame && now >= closeGuardUntil) {
      const viewHeight = list.clientHeight;
      const contentHeight = measureContentHeight();
      const base = computeBase(contentHeight, viewHeight);
      const neededNow = Math.max(0, Math.ceil(list.scrollTop + viewHeight - contentHeight));
      if (neededNow < holdOverscroll) {
        holdOverscroll = Math.max(base, neededNow);
        if (holdOverscroll <= base) holdOverscroll = 0;
        applyOverscroll(Math.max(base, holdOverscroll));
      }
    }
  };

  const mutations = new MutationObserver(records => {
    const removedTab = records.some(record =>
      record.type === 'childList'
      && Array.from(record.removedNodes).some(node => node.nodeType === 1 && (node as Element).matches?.('.tab-unit, .tab'))
    );
    if (removedTab) {
      sync(true);
    } else {
      scheduleSync();
    }
  });
  mutations.observe(list, { childList: true });

  const shellMutations = new MutationObserver(scheduleSync);
  shellMutations.observe(shell, { attributes: true, attributeFilter: ['class'] });

  const resize = new ResizeObserver(scheduleSync);
  resize.observe(list);

  tabs.addEventListener('pointerenter', onPointerEnter);
  tabs.addEventListener('pointerleave', onPointerLeave);
  tabs.addEventListener('pointerdown', onPointerDown, true);
  list.addEventListener('wheel', onWheel, { passive: true });
  list.addEventListener('scroll', onScroll, { passive: true });

  sync(false);

  return () => {
    disposed = true;
    cancelSettle();
    if (updateFrame) cancelAnimationFrame(updateFrame);
    mutations.disconnect();
    shellMutations.disconnect();
    resize.disconnect();
    tabs.removeEventListener('pointerenter', onPointerEnter);
    tabs.removeEventListener('pointerleave', onPointerLeave);
    tabs.removeEventListener('pointerdown', onPointerDown, true);
    list.removeEventListener('wheel', onWheel);
    list.removeEventListener('scroll', onScroll);
    list.style.removeProperty('--tab-overscroll');
  };
}
