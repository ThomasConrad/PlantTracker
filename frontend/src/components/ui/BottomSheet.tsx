import {
  Component,
  JSX,
  Show,
  createSignal,
  createEffect,
  onCleanup,
} from "solid-js";
import {
  makeTransformScheduler,
  VelocityTracker,
  translateY,
  SNAP_TRANSITION,
  FLING_THRESHOLD,
  detectDirection,
} from "@/utils/touch";

export interface BottomSheetProps {
  /** Whether the sheet is visible */
  open: boolean;
  /** Called when the user dismisses the sheet (drag down past threshold) */
  onDismiss: () => void;
  /** Optional: called when sheet open/close state changes */
  onOpenChange?: (isFullOpen: boolean) => void;
  /** Header content (rendered above the scrollable area) */
  header?: JSX.Element;
  /** Custom backdrop content (e.g. an image). Replaces the default dim overlay. */
  backdrop?: JSX.Element;
  /** Main scrollable content */
  children: JSX.Element;
  /** Height from top when fully expanded (px). Default 56. */
  fullTopOffset?: number;
  /** Fraction of viewport for mid (collapsed) position. Default 0.55 */
  midFraction?: number;
  /** Visible sheet height at the smallest snap point. Omit for two-position sheets. */
  collapsedVisibleHeight?: number;
  /** Whether sheet can be dismissed by dragging below mid. Default true. */
  dismissible?: boolean;
  /** Bottom inset (px) to reserve for nav bar or other fixed elements. Default 0. */
  bottomInset?: number;
  /** Extra class on the overlay container */
  class?: string;
}

export const BottomSheet: Component<BottomSheetProps> = (props) => {
  const FULL_TOP = () => props.fullTopOffset ?? 56;
  const MID_FRACTION = () => props.midFraction ?? 0.55;

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const [_sheetOpen, setSheetOpen] = createSignal(false);
  const [visible, setVisible] = createSignal(false);

  let overlayRef: HTMLDivElement | undefined;
  let scrollRef: HTMLDivElement | undefined;
  let backdropRef: HTMLDivElement | undefined;
  let cleanup: (() => void) | undefined;

  const visualViewportTop = () => window.visualViewport?.offsetTop ?? 0;
  const visualViewportHeight = () =>
    window.visualViewport?.height || window.innerHeight;
  const viewportBottom = () =>
    visualViewportTop() + visualViewportHeight() - (props.bottomInset ?? 0);
  const canDismiss = () =>
    props.dismissible !== false && !props.collapsedVisibleHeight;
  const getFullTop = () => visualViewportTop() + FULL_TOP();
  // Panel height extends to the FULL viewport bottom (behind the nav bar)
  // so there's no visible seam between panel and nav.
  const panelHeight = () =>
    Math.max(120, visualViewportTop() + visualViewportHeight() - getFullTop());
  const getMidTop = () =>
    visualViewportTop() +
    (visualViewportHeight() - (props.bottomInset ?? 0)) * MID_FRACTION();
  const getCollapsedTop = () =>
    props.collapsedVisibleHeight
      ? Math.max(getMidTop(), viewportBottom() - props.collapsedVisibleHeight)
      : getDismissTop();
  const getDismissTop = () =>
    visualViewportTop() +
    (visualViewportHeight() - (props.bottomInset ?? 0)) * 0.85;

  const clampOverlayTop = (y: number) =>
    Math.max(getFullTop(), Math.min(getCollapsedTop(), y));

  const setupGestures = () => {
    if (!overlayRef || !scrollRef) return;

    const overlay = overlayRef;
    const scrollEl = scrollRef;

    const scheduleY = makeTransformScheduler((y) => {
      overlay.style.height = panelHeight() + "px";
      translateY(overlay, y);
    });

    const velocity = new VelocityTracker();
    let dragging = false;
    let scrolling = false;
    let pending = false;
    let direction: "horizontal" | "vertical" | null = null;
    let startY = 0;
    let startX = 0;
    let startTop = 0;
    let latestTop = 0;
    let startedOnInteractive = false;

    function isInteractiveTarget(target: EventTarget | null) {
      return Boolean(
        (target as HTMLElement | null)?.closest(
          "button, a, input, select, textarea, [role='button'], [data-bottom-sheet-no-drag]",
        ),
      );
    }

    function getLiveTop() {
      return overlay.getBoundingClientRect().top;
    }

    /** Is the sheet at (or very close to) the full/top snap position? */
    function isAtTop() {
      return getLiveTop() <= getFullTop() + 2;
    }

    /** Lock content scroll when sheet is not at the top position */
    function lockScroll() {
      scrollEl.style.overflowY = "hidden";
      scrollEl.scrollTop = 0;
    }

    /** Unlock content scroll when sheet reaches the top position */
    function unlockScroll() {
      scrollEl.style.overflowY = "auto";
    }

    function snapOverlay(vel: number, currentTop: number) {
      overlay.style.transition = SNAP_TRANSITION;
      const midTop = getMidTop();
      const fullTop = getFullTop();
      const collapsedTop = getCollapsedTop();
      const dismissThreshold = (midTop + getDismissTop()) / 2;
      const snapPoints = props.collapsedVisibleHeight
        ? [fullTop, midTop, collapsedTop]
        : [fullTop, midTop];

      // Dismiss if dragged far down or flung down fast
      if (
        canDismiss() &&
        (vel > FLING_THRESHOLD * 1.5 || currentTop > dismissThreshold)
      ) {
        translateY(overlay, viewportBottom());
        lockScroll();
        setTimeout(() => props.onDismiss(), 350);
        return;
      }

      let snapTo: number;
      if (vel < -FLING_THRESHOLD) {
        snapTo =
          [...snapPoints].reverse().find((point) => point < currentTop - 2) ??
          fullTop;
      } else if (vel > FLING_THRESHOLD) {
        snapTo =
          snapPoints.find((point) => point > currentTop + 2) ??
          snapPoints[snapPoints.length - 1];
      } else {
        snapTo = snapPoints.reduce((nearest, point) =>
          Math.abs(point - currentTop) < Math.abs(nearest - currentTop)
            ? point
            : nearest,
        );
      }

      overlay.style.height = panelHeight() + "px";
      translateY(overlay, snapTo);
      const isOpen = snapTo <= fullTop + 2;
      setSheetOpen(isOpen);
      props.onOpenChange?.(isOpen);

      // Lock or unlock scroll based on final snap position
      if (isOpen) {
        unlockScroll();
      } else {
        lockScroll();
      }
    }

    const onTouchStart = (e: TouchEvent) => {
      // Cancel any in-flight animation
      scheduleY.cancel();

      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      startTop = getLiveTop();
      latestTop = startTop;
      velocity.start(startY);
      dragging = false;
      scrolling = false;
      pending = true;
      direction = null;
      startedOnInteractive = isInteractiveTarget(e.target);
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!pending) return;
      if (startedOnInteractive) return;

      const x = e.touches[0].clientX;
      const y = e.touches[0].clientY;
      const dx = x - startX;
      const dy = y - startY;

      // Determine direction on first move
      if (!direction) {
        direction = detectDirection(dx, dy);
      }
      if (direction === "horizontal") return;
      if (direction !== "vertical") return;

      // Already decided this gesture is a content scroll
      if (scrolling) return;

      // ─── Sheet NOT at top: always drag the sheet ──────────────────────
      if (!isAtTop() && !dragging) {
        e.preventDefault();
        dragging = true;
        overlay.style.transition = "none";
        startY = y;
        startTop = getLiveTop();
        latestTop = startTop;
        velocity.start(y);
      }

      // ─── Sheet AT top: decide scroll vs drag ──────────────────────────
      if (isAtTop() && !dragging) {
        const inScrollArea = (e.target as HTMLElement)?.closest(".bottom-sheet-scroll");
        if (inScrollArea) {
          // If user is pulling down and content is at scroll top → start dragging
          if (dy > 0 && scrollEl.scrollTop <= 0) {
            e.preventDefault();
            dragging = true;
            overlay.style.transition = "none";
            startY = y;
            startTop = getLiveTop();
            latestTop = startTop;
            velocity.start(y);
          } else {
            // Allow native content scroll
            scrolling = true;
            return;
          }
        } else {
          // Touch on handle or header area — always drag
          e.preventDefault();
          dragging = true;
          overlay.style.transition = "none";
          startY = y;
          startTop = getLiveTop();
          latestTop = startTop;
          velocity.start(y);
        }
      }

      // ─── Apply drag movement ──────────────────────────────────────────
      if (dragging) {
        e.preventDefault();
        velocity.update(y);
        latestTop = clampOverlayTop(startTop + (y - startY));
        scheduleY(startTop + (y - startY));
      }
    };

    const onTouchEnd = () => {
      if (!pending) return;
      pending = false;
      scrolling = false;
      startedOnInteractive = false;
      if (!dragging) return;
      dragging = false;
      scheduleY.cancel();
      overlay.style.height = panelHeight() + "px";
      translateY(overlay, latestTop);
      snapOverlay(velocity.velocity, latestTop);
    };

    const onViewportChange = () => {
      if (!overlayRef) return;
      const currentTop = clampOverlayTop(getLiveTop());
      overlay.style.height = panelHeight() + "px";
      translateY(overlay, currentTop);
    };

    overlay.addEventListener("touchstart", onTouchStart, { passive: false });
    overlay.addEventListener("touchmove", onTouchMove, { passive: false });
    overlay.addEventListener("touchend", onTouchEnd);
    overlay.addEventListener("touchcancel", onTouchEnd);
    window.addEventListener("resize", onViewportChange);
    window.visualViewport?.addEventListener("resize", onViewportChange);
    window.visualViewport?.addEventListener("scroll", onViewportChange);

    // Initial scroll lock state based on starting position
    if (!isAtTop()) {
      lockScroll();
    }

    return () => {
      scheduleY.cancel();
      overlay.removeEventListener("touchstart", onTouchStart);
      overlay.removeEventListener("touchmove", onTouchMove);
      overlay.removeEventListener("touchend", onTouchEnd);
      overlay.removeEventListener("touchcancel", onTouchEnd);
      window.removeEventListener("resize", onViewportChange);
      window.visualViewport?.removeEventListener("resize", onViewportChange);
      window.visualViewport?.removeEventListener("scroll", onViewportChange);
      // Restore scroll when cleaning up
      scrollEl.style.overflowY = "";
    };
  };

  // Animate in when opened
  createEffect(() => {
    if (props.open) {
      setVisible(true);
      // Wait for DOM, then animate from bottom to mid
      requestAnimationFrame(() => {
        if (!overlayRef) return;
        const overlay = overlayRef;
        overlay.style.height = panelHeight() + "px";
        // Start off-screen
        translateY(overlay, viewportBottom());
        overlay.style.transition = "none";

        requestAnimationFrame(() => {
          overlay.style.transition = SNAP_TRANSITION;
          translateY(overlay, getMidTop());
          setSheetOpen(false);

          // Setup gestures
          cleanup?.();
          cleanup = setupGestures();
        });
      });
    } else {
      // Animate out
      if (overlayRef) {
        overlayRef.style.transition = SNAP_TRANSITION;
        translateY(overlayRef, viewportBottom());
      }
      // Remove after animation
      setTimeout(() => {
        setVisible(false);
        setSheetOpen(false);
        cleanup?.();
        cleanup = undefined;
      }, 350);
    }
  });

  onCleanup(() => {
    cleanup?.();
  });

  // Dismiss on backdrop tap
  const handleBackdropClick = () => {
    if (canDismiss()) {
      props.onDismiss();
    }
  };

  return (
    <Show when={visible()}>
      <div class="bottom-sheet-container">
        {/* Backdrop: custom content or default dim */}
        <Show
          when={props.backdrop}
          fallback={
            <div
              ref={backdropRef}
              class={`bottom-sheet-backdrop ${props.open ? "bottom-sheet-backdrop-visible" : ""}`}
              onClick={handleBackdropClick}
            />
          }
        >
          <div
            ref={backdropRef}
            class={`bottom-sheet-backdrop-custom ${props.open ? "bottom-sheet-backdrop-custom-visible" : ""}`}
            onClick={handleBackdropClick}
          >
            {props.backdrop}
          </div>
        </Show>

        {/* Sheet */}
        <div
          ref={overlayRef}
          class={`bottom-sheet-panel ${props.class || ""}`}
        >
          {/* Drag handle */}
          <button class="bottom-sheet-handle" aria-label="Drag to resize" />

          {/* Header */}
          <Show when={props.header}>
            <div class="bottom-sheet-header">{props.header}</div>
          </Show>

          {/* Scrollable content */}
          <div
            class="bottom-sheet-scroll"
            ref={scrollRef}
            style={{ "padding-bottom": `${props.bottomInset ?? 0}px` }}
          >
            {props.children}
          </div>
        </div>
      </div>
    </Show>
  );
};
