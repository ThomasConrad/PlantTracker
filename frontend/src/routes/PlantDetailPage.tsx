import {
  Component,
  createEffect,
  createSignal,
  Show,
  onCleanup,
} from "solid-js";
import { A, useParams } from "@solidjs/router";
import { plantsStore } from "@/stores/plants";
import { LoadingSpinner } from "@/components/ui/LoadingSpinner";
import { Button } from "@/components/ui/Button";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { ActivityLog } from "@/components/plants/ActivityLog";
import { PhotoGallery } from "@/components/plants/PhotoGallery";
import { PlantHistoryTimeline } from "@/components/plants/PlantHistoryTimeline";
import { PlantMemories } from "@/components/plants/PlantMemories";
import { PlantAttributes } from "@/components/plants/PlantAttributes";
import { PlantHearts } from "@/components/plants/PlantHearts";
import { calculateDaysUntil, formatDate, isOverdue } from "@/utils/date";
import { createMediaQuery } from "@/utils/mediaQuery";
import { coachApi, type PendingSuggestion } from "@/api/coach";

/** Pinch-to-zoom gesture handler for the backdrop image.
 *
 * iOS Safari ignores `touch-action: none` for pinch gestures in many cases.
 * To reliably prevent native zoom we must:
 * 1. Intercept WebKit's proprietary `gesturestart`/`gesturechange` events
 * 2. Attach a document-level `touchmove` listener (passive:false) that
 *    prevents default when 2+ touches are within the container
 * 3. Use capture-phase listeners on the container itself for the transform logic
 */
function setupPinchZoom(container: HTMLElement) {
  let scale = 1;
  let tx = 0;
  let ty = 0;
  let startScale = 1;
  let startDist = 0;
  let startMidX = 0;
  let startMidY = 0;
  let startTx = 0;
  let startTy = 0;
  let isPinching = false;

  const applyTransform = () => {
    container.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    container.style.transformOrigin = "center center";
  };

  const clampTranslate = () => {
    if (scale <= 1) {
      tx = 0;
      ty = 0;
      return;
    }
    const rect = container.getBoundingClientRect();
    const baseW = rect.width / scale;
    const baseH = rect.height / scale;
    const maxX = (baseW * (scale - 1)) / 2;
    const maxY = (baseH * (scale - 1)) / 2;
    tx = Math.max(-maxX, Math.min(maxX, tx));
    ty = Math.max(-maxY, Math.min(maxY, ty));
  };

  const getDist = (t1: Touch, t2: Touch) =>
    Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

  // ─── Prevent Safari native gesture zoom ────────────────────────────────────
  const preventGesture = (e: Event) => {
    e.preventDefault();
  };

  // Document-level: block native scroll/zoom when 2 fingers touch inside container
  const docTouchMove = (e: TouchEvent) => {
    if (e.touches.length >= 2 && isPinching) {
      e.preventDefault();
    }
  };

  // ─── Touch handlers (capture phase on container) ───────────────────────────
  const onTouchStart = (e: TouchEvent) => {
    if (e.touches.length === 2) {
      e.preventDefault();
      e.stopPropagation();
      isPinching = true;
      startDist = getDist(e.touches[0], e.touches[1]);
      startScale = scale;
      startMidX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      startMidY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      startTx = tx;
      startTy = ty;
    }
  };

  const onTouchMove = (e: TouchEvent) => {
    if (e.touches.length === 2 && isPinching) {
      e.preventDefault();
      e.stopPropagation();
      const dist = getDist(e.touches[0], e.touches[1]);
      scale = Math.max(1, Math.min(5, startScale * (dist / startDist)));

      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      tx = startTx + (midX - startMidX);
      ty = startTy + (midY - startMidY);
      clampTranslate();
      applyTransform();
    }
  };

  const onTouchEnd = () => {
    if (!isPinching) return;
    isPinching = false;
    if (scale <= 1.05) {
      scale = 1;
      tx = 0;
      ty = 0;
    } else {
      clampTranslate();
    }
    container.style.transition = "transform 0.2s ease";
    applyTransform();
    setTimeout(() => {
      container.style.transition = "";
    }, 200);
  };

  // ─── Register all listeners ────────────────────────────────────────────────
  // Capture-phase on container for the actual pinch logic
  container.addEventListener("touchstart", onTouchStart, {
    capture: true,
    passive: false,
  });
  container.addEventListener("touchmove", onTouchMove, {
    capture: true,
    passive: false,
  });
  container.addEventListener("touchend", onTouchEnd, { capture: true });
  container.addEventListener("touchcancel", onTouchEnd, { capture: true });

  // WebKit gesture events – these fire INSTEAD of/alongside touch events on Safari
  // Preventing them stops Safari's native pinch zoom
  container.addEventListener("gesturestart", preventGesture, {
    passive: false,
  });
  container.addEventListener("gesturechange", preventGesture, {
    passive: false,
  });
  container.addEventListener("gestureend", preventGesture, { passive: false });

  // Document-level touchmove to catch events that bubble past the container
  document.addEventListener("touchmove", docTouchMove, { passive: false });

  return () => {
    container.removeEventListener("touchstart", onTouchStart, {
      capture: true,
    });
    container.removeEventListener("touchmove", onTouchMove, { capture: true });
    container.removeEventListener("touchend", onTouchEnd, { capture: true });
    container.removeEventListener("touchcancel", onTouchEnd, { capture: true });
    container.removeEventListener("gesturestart", preventGesture);
    container.removeEventListener("gesturechange", preventGesture);
    container.removeEventListener("gestureend", preventGesture);
    document.removeEventListener("touchmove", docTouchMove);
  };
}

export const PlantDetailPage: Component = () => {
  const params = useParams();
  const [showArchiveConfirm, setShowArchiveConfirm] = createSignal(false);
  const [archiving, setArchiving] = createSignal(false);
  const [quickActionLoading, setQuickActionLoading] = createSignal<
    Record<string, boolean>
  >({});
  const [quickActionError, setQuickActionError] = createSignal<string | null>(
    null,
  );
  const [suggestions, setSuggestions] = createSignal<PendingSuggestion[]>([]);

  createEffect(() => {
    if (params.id) {
      plantsStore.loadPlant(params.id);
      coachApi
        .getPlantSuggestions(params.id)
        .then((resp) => {
          setSuggestions(resp.suggestions);
        })
        .catch(() => {});
    }
  });

  // Matches the `sm` breakpoint where the app shell switches to desktop.
  // Narrower screens get the touch-driven bottom sheet.
  const isWide = createMediaQuery("(min-width: 640px)");

  createEffect(() => {
    if (isWide()) return;
    document.body.classList.add("plant-detail-sheet-active");
    onCleanup(() => {
      document.body.classList.remove("plant-detail-sheet-active");
    });
  });

  let cleanupPinch: (() => void) | undefined;

  const attachPinchZoom = (el: HTMLDivElement) => {
    cleanupPinch?.();
    cleanupPinch = setupPinchZoom(el);
  };

  onCleanup(() => {
    cleanupPinch?.();
  });

  const handleArchiveToggle = async () => {
    try {
      setArchiving(true);
      const plant = plantsStore.selectedPlant;
      if (!plant) return;

      if (plant.archivedAt) {
        await plantsStore.unarchivePlant(params.id);
      } else {
        await plantsStore.archivePlant(params.id);
      }
    } catch (error) {
      console.error("Failed to update archive status:", error);
    } finally {
      setArchiving(false);
      setShowArchiveConfirm(false);
    }
  };

  const handleQuickCare = async (careTaskId: string) => {
    try {
      setQuickActionError(null);
      setQuickActionLoading((prev) => ({ ...prev, [careTaskId]: true }));
      await plantsStore.createTrackingEntry(params.id, {
        careTaskIds: [careTaskId],
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      console.error("Failed to create quick care entry:", error);
      setQuickActionError("Could not save that action. Please try again.");
    } finally {
      setQuickActionLoading((prev) => ({ ...prev, [careTaskId]: false }));
    }
  };

  const QuickCareButton: Component<{
    careTaskId: string;
    label: string;
    overdue?: boolean;
    size?: "sm" | "md" | "lg";
    class?: string;
  }> = (props) => (
    <Button
      variant={props.overdue ? "danger" : "primary"}
      size={props.size || "sm"}
      class={props.class}
      onClick={() => handleQuickCare(props.careTaskId)}
      loading={quickActionLoading()[props.careTaskId]}
    >
      {props.label}
    </Button>
  );

  const getCareStatus = (
    lastDate: string | null,
    intervalDays: number | null,
    actionLabel: string,
  ) => {
    if (!intervalDays) {
      return {
        title: `No ${actionLabel.toLowerCase()} schedule`,
        detail: "Enable this in Edit Plant.",
        statusClass: "border-gray-200 bg-gray-50 text-gray-700",
        badgeLabel: "No schedule",
        badgeClass: "bg-gray-100 text-gray-700",
      };
    }

    const overdue = isOverdue(lastDate, intervalDays);
    const days = calculateDaysUntil(lastDate, intervalDays);

    if (overdue) {
      return {
        title: `${actionLabel} overdue`,
        detail: "Due now.",
        statusClass: "border-red-200 bg-red-50 text-red-800",
        badgeLabel: "Overdue",
        badgeClass: "bg-red-100 text-red-700",
      };
    }

    if (days === 0) {
      return {
        title: `${actionLabel} today`,
        detail: "You are on schedule.",
        statusClass: "border-amber-200 bg-amber-50 text-amber-800",
        badgeLabel: "Due today",
        badgeClass: "bg-amber-100 text-amber-700",
      };
    }

    if (days === 1) {
      return {
        title: `${actionLabel} tomorrow`,
        detail: "You are on schedule.",
        statusClass: "border-emerald-200 bg-emerald-50 text-emerald-800",
        badgeLabel: "Due tomorrow",
        badgeClass: "bg-emerald-100 text-emerald-700",
      };
    }

    return {
      title: `${actionLabel} in ${days} days`,
      detail: "You are on schedule.",
      statusClass: "border-emerald-200 bg-emerald-50 text-emerald-800",
      badgeLabel: `In ${days} days`,
      badgeClass: "bg-emerald-100 text-emerald-700",
    };
  };

  return (
    <Show
      when={plantsStore.selectedPlant && !plantsStore.loading}
      fallback={
        <div class="flex justify-center py-16 sm:py-20">
          <div class="flex flex-col items-center gap-4">
            <LoadingSpinner size="lg" />
            <div class="text-center">
              <p class="text-sm sm:text-base text-gray-500 font-medium">
                Loading plant details...
              </p>
              <p class="text-xs sm:text-sm text-gray-400 mt-1">
                Please wait while we fetch your plant information
              </p>
            </div>
          </div>
        </div>
      }
    >
      {(() => {
        const plant = plantsStore.selectedPlant!;
        const activeTasks = (plant.careTasks || []).filter(
          (t) => !t.archivedAt,
        );
        const taskStatuses = activeTasks.map((task) => ({
          task,
          status: getCareStatus(
            task.lastPerformed ?? null,
            task.intervalDays ?? null,
            task.name,
          ),
          overdue:
            Boolean(task.intervalDays) &&
            isOverdue(task.lastPerformed ?? null, task.intervalDays!),
        }));

        const renderBackdrop = () => (
          <div
            class="plant-detail-backdrop relative h-full w-full overflow-hidden"
            ref={attachPinchZoom}
            style={{ "touch-action": "none" }}
          >
            <Show
              when={plant.previewUrl}
              fallback={
                <div class="w-full h-full bg-gradient-to-br from-green-400 via-green-500 to-green-600 flex items-center justify-center">
                  <svg
                    class="h-24 w-24 text-white/50"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                  >
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      stroke-width={1.5}
                      d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z"
                    />
                  </svg>
                </div>
              }
            >
              <img
                src={plant.previewUrl!}
                alt={plant.name}
                class="w-full h-full object-cover"
              />
            </Show>
            <div class="absolute inset-0 bg-black/20 pointer-events-none"></div>
            <div class="absolute inset-x-0 top-0 z-10 flex items-center justify-between p-4 bg-gradient-to-b from-black/50 to-transparent pointer-events-none">
              <A
                href="/plants"
                class="p-2 rounded-full bg-white/20 backdrop-blur-sm text-white hover:bg-white/30 transition-colors pointer-events-auto"
                onClick={(event) => event.stopPropagation()}
              >
                <svg
                  class="h-6 w-6"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    stroke-width={2}
                    d="M15 19l-7-7 7-7"
                  />
                </svg>
              </A>
              <div class="min-w-0 px-3 text-center">
                <h1 class="truncate text-xl font-bold text-white drop-shadow-lg">
                  {plant.name}
                </h1>
                <p class="truncate text-sm text-white/80 italic">
                  {plant.genus}
                </p>
              </div>
              <div class="flex items-center gap-2 pointer-events-auto">
                <A
                  href={`/plants/${plant.id}/coach`}
                  class="p-2 rounded-full bg-white/20 backdrop-blur-sm text-white hover:bg-white/30 transition-colors"
                  title="Plant Coach"
                  onClick={(event) => event.stopPropagation()}
                >
                  <svg
                    class="h-6 w-6"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                  >
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      stroke-width={2}
                      d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z"
                    />
                  </svg>
                </A>
                <A
                  href={`/plants/${plant.id}/edit`}
                  class="p-2 rounded-full bg-white/20 backdrop-blur-sm text-white hover:bg-white/30 transition-colors"
                  onClick={(event) => event.stopPropagation()}
                >
                  <svg
                    class="h-6 w-6"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                  >
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      stroke-width={2}
                      d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"
                    />
                  </svg>
                </A>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    setShowArchiveConfirm(true);
                  }}
                  class="p-2 rounded-full bg-white/20 backdrop-blur-sm text-white hover:bg-white/30 transition-colors"
                  aria-label={
                    plant.archivedAt ? "Unarchive plant" : "Archive plant"
                  }
                >
                  <svg
                    class="h-6 w-6"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                  >
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      stroke-width={2}
                      d="M5 8h14M7 8V6a1 1 0 011-1h8a1 1 0 011 1v2m-9 4h8m-8 4h8M6 8v10a2 2 0 002 2h8a2 2 0 002-2V8"
                    />
                  </svg>
                </button>
              </div>
            </div>
          </div>
        );

        const renderSections = () => (
          <>
            {/* Quick care buttons */}
            <div class="bg-white border-b border-gray-100 shadow-sm px-4 py-3 sm:border sm:rounded-xl">
              <div
                class={`grid gap-3 ${taskStatuses.length > 1 ? "grid-cols-2" : "grid-cols-1"}`}
              >
                {taskStatuses.map(({ task, overdue }) => (
                  <QuickCareButton
                    careTaskId={task.id}
                    label={`${task.icon || ""} ${task.name} now`.trim()}
                    overdue={overdue}
                    size="md"
                    class="min-h-[44px] w-full"
                  />
                ))}
              </div>
              <Show when={quickActionError()}>
                <p class="text-xs text-red-600 mt-2">{quickActionError()}</p>
              </Show>
            </div>

            <div class="px-4 space-y-6 sm:px-0">
              {/* Care Today */}
              <section class="bg-white shadow-sm rounded-xl border border-gray-200 overflow-hidden">
                <div class="px-4 py-4 border-b border-gray-100 bg-gray-50/60">
                  <h2 class="text-base font-semibold text-gray-900">
                    Care Today
                  </h2>
                </div>
                <div class="p-4 space-y-3">
                  {taskStatuses.map(({ task, status }) => (
                    <div class={`rounded-xl border p-3 ${status.statusClass}`}>
                      <div class="flex items-start justify-between gap-3">
                        <div class="min-w-0">
                          <div class="flex items-center gap-2">
                            <span class="text-sm">
                              {task.icon || "\uD83C\uDF31"}
                            </span>
                            <p class="text-sm font-semibold">{status.title}</p>
                          </div>
                          <p class="text-xs mt-1 opacity-90">{status.detail}</p>
                          <Show when={task.lastPerformed}>
                            <p class="text-xs mt-2 opacity-80">
                              Last: {formatDate(task.lastPerformed!)}
                            </p>
                          </Show>
                        </div>
                        <span
                          class={`inline-flex items-center rounded-full px-2 py-1 text-[11px] font-semibold ${status.badgeClass}`}
                        >
                          {status.badgeLabel}
                        </span>
                      </div>
                    </div>
                  ))}
                  <Show when={taskStatuses.length === 0}>
                    <p class="text-sm text-gray-500">
                      No care tasks configured.
                    </p>
                  </Show>
                </div>
              </section>

              {/* Photo Gallery */}
              <PhotoGallery
                plantId={plant.id}
                mode="preview"
                fullTimelineHref={`/plants/${plant.id}/photos`}
              />

              {/* Plant Attributes */}
              <PlantAttributes
                plantId={plant.id}
                initialAttributes={plant.attributes}
              />

              {/* Plant Memories */}
              <PlantMemories plantId={plant.id} />

              {/* Coach Suggestions */}
              <Show when={suggestions().length > 0}>
                <section class="bg-white shadow-sm rounded-xl border border-gray-200 overflow-hidden">
                  <div class="px-4 py-4 border-b border-gray-100 bg-gray-50/60">
                    <div class="flex items-center gap-2">
                      <span class="text-amber-500 text-sm">
                        {"\uD83D\uDCA1"}
                      </span>
                      <h2 class="text-base font-semibold text-gray-900">
                        Coach Suggestions
                      </h2>
                    </div>
                  </div>
                  <div class="p-4 space-y-2">
                    {suggestions().map((suggestion) => (
                      <div class="flex items-center gap-3 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2.5">
                        <p class="flex-1 text-xs text-gray-700 leading-relaxed">
                          {suggestion.description}
                        </p>
                        <div class="flex-shrink-0 flex gap-1">
                          <button
                            onClick={async () => {
                              try {
                                await coachApi.acceptSuggestion(suggestion.id);
                                setSuggestions((prev) =>
                                  prev.filter((s) => s.id !== suggestion.id),
                                );
                              } catch {
                                // Silently ignore
                              }
                            }}
                            class="w-7 h-7 rounded-full bg-green-100 text-green-600 flex items-center justify-center hover:bg-green-200 transition-colors"
                            title="Accept"
                          >
                            <svg
                              class="w-3.5 h-3.5"
                              fill="none"
                              stroke="currentColor"
                              viewBox="0 0 24 24"
                            >
                              <path
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                stroke-width="2.5"
                                d="M5 13l4 4L19 7"
                              />
                            </svg>
                          </button>
                          <button
                            onClick={async () => {
                              try {
                                await coachApi.dismissSuggestion(suggestion.id);
                                setSuggestions((prev) =>
                                  prev.filter((s) => s.id !== suggestion.id),
                                );
                              } catch {
                                // Silently ignore
                              }
                            }}
                            class="w-7 h-7 rounded-full bg-gray-100 text-gray-400 flex items-center justify-center hover:bg-gray-200 transition-colors"
                            title="Dismiss"
                          >
                            <svg
                              class="w-3.5 h-3.5"
                              fill="none"
                              stroke="currentColor"
                              viewBox="0 0 24 24"
                            >
                              <path
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                stroke-width="2"
                                d="M6 18L18 6M6 6l12 12"
                              />
                            </svg>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              </Show>

              {/* Advanced: Activity Log & Timeline */}
              <details class="bg-white shadow-sm rounded-xl border border-gray-200 overflow-hidden">
                <summary class="px-4 py-4 cursor-pointer list-none select-none flex items-center justify-between gap-3 bg-gray-50/60">
                  <h2 class="text-base font-semibold text-gray-900">
                    Advanced
                  </h2>
                  <span class="text-xs text-gray-500">Expand</span>
                </summary>
                <div class="p-4 border-t border-gray-100 space-y-4">
                  <ActivityLog plant={plant} />
                  <PlantHistoryTimeline plant={plant} />
                </div>
              </details>
            </div>
          </>
        );

        const renderDesktop = () => (
          <div class="px-4 pb-8 sm:px-0">
            <A
              href="/plants"
              class="mb-4 inline-flex items-center gap-1 text-sm font-medium text-gray-600 hover:text-gray-900"
            >
              <span aria-hidden="true">{"\u2190"}</span> All plants
            </A>
            <div class="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-start">
              <div class="aspect-video overflow-hidden rounded-2xl border border-gray-200 lg:sticky lg:top-6 lg:aspect-square">
                <Show
                  when={plant.previewUrl}
                  fallback={
                    <div class="flex h-full w-full items-center justify-center bg-gradient-to-br from-green-400 via-green-500 to-green-600 text-6xl">
                      {"\uD83E\uDEB4"}
                    </div>
                  }
                >
                  <img
                    src={plant.previewUrl!}
                    alt={plant.name}
                    class="h-full w-full object-cover"
                  />
                </Show>
              </div>
              <div class="min-w-0 space-y-5">
                <header class="flex flex-wrap items-start justify-between gap-3">
                  <div class="min-w-0">
                    <h1 class="truncate text-2xl font-bold text-gray-900">
                      {plant.name}
                    </h1>
                    <p class="text-sm italic text-gray-500">{plant.genus}</p>
                    <div class="mt-1">
                      <PlantHearts plantId={plant.id} class="text-sm" />
                    </div>
                  </div>
                  <div class="flex gap-2">
                    <A
                      href={`/plants/${plant.id}/coach`}
                      class="btn btn-primary btn-sm"
                    >
                      Plant Coach
                    </A>
                    <A
                      href={`/plants/${plant.id}/edit`}
                      class="btn btn-outline btn-sm"
                    >
                      Edit
                    </A>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setShowArchiveConfirm(true)}
                    >
                      {plant.archivedAt ? "Unarchive" : "Archive"}
                    </Button>
                  </div>
                </header>
                {renderSections()}
              </div>
            </div>
          </div>
        );

        return (
          <>
            <Show
              when={isWide()}
              fallback={
                <BottomSheet
                  open={true}
                  onDismiss={() => undefined}
                  backdrop={renderBackdrop()}
                  fullTopOffset={60}
                  midFraction={0.5}
                  collapsedVisibleHeight={80}
                  bottomInset={82}
                  dismissible={false}
                  class="plant-detail-sheet"
                >
                  <div class="space-y-5 pb-32">
                    {/* Plant name & health */}
                    <div class="px-5 pt-1">
                      <div class="flex items-center gap-3">
                        <div class="flex-1 min-w-0">
                          <h2 class="text-xl font-bold text-gray-900 truncate">
                            {plant.name}
                          </h2>
                          <p class="text-sm text-gray-500 italic">
                            {plant.genus}
                          </p>
                          <div class="mt-1">
                            <PlantHearts plantId={plant.id} class="text-sm" />
                          </div>
                        </div>
                      </div>
                    </div>

                    {renderSections()}
                  </div>
                </BottomSheet>
              }
            >
              {renderDesktop()}
            </Show>

            {/* Archive confirmation modal */}
            <Show when={showArchiveConfirm()}>
              <div class="fixed inset-0 bg-gray-900/50 backdrop-blur-sm flex items-center justify-center p-4 z-[70]">
                <div class="bg-white rounded-2xl max-w-md w-full shadow-2xl ring-1 ring-gray-200">
                  <div class="px-6 py-5 border-b border-gray-100">
                    <h3 class="text-lg font-semibold text-gray-900">
                      {plant.archivedAt ? "Unarchive Plant" : "Archive Plant"}
                    </h3>
                    <p class="text-sm text-gray-500">
                      {plant.archivedAt
                        ? "This plant will appear in your active list again."
                        : "This plant will be hidden from the default list."}
                    </p>
                  </div>
                  <div class="px-6 py-4">
                    <p class="text-sm text-gray-600 leading-relaxed">
                      {plant.archivedAt
                        ? `Unarchive "${plant.name}"?`
                        : `Archive "${plant.name}"? You can unarchive it later.`}
                    </p>
                  </div>
                  <div class="px-6 py-4 bg-gray-50 rounded-b-2xl flex justify-end space-x-3">
                    <Button
                      variant="outline"
                      onClick={() => setShowArchiveConfirm(false)}
                      disabled={archiving()}
                      class="shadow-sm"
                    >
                      Cancel
                    </Button>
                    <Button
                      variant="primary"
                      onClick={handleArchiveToggle}
                      loading={archiving()}
                      disabled={archiving()}
                      class="shadow-sm"
                    >
                      {plant.archivedAt ? "Unarchive" : "Archive"}
                    </Button>
                  </div>
                </div>
              </div>
            </Show>
          </>
        );
      })()}
    </Show>
  );
};
