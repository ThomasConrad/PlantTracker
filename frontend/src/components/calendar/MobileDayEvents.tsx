import {
  Component,
  For,
  Show,
  createMemo,
  onCleanup,
  onMount,
} from "solid-js";
import type { Plant } from "@/types";
import type { components } from "@/types/api-generated";
import {
  FLING_THRESHOLD,
  SNAP_TRANSITION,
  SWIPE_FRACTION,
  VelocityTracker,
  detectDirection,
  makeTransformScheduler,
  translateX,
} from "@/utils/touch";
import { getActivityTitle } from "@/utils/activityPresentation";

type TrackingEntry = components["schemas"]["TrackingEntry"];

interface CalendarEvent {
  id: string;
  title: string;
  plant: Plant;
  entry: TrackingEntry | null;
  date: Date;
  type: "care" | "measurement" | "note" | "photo" | "scheduled";
}

interface MobileDayEventsProps {
  selectedDate: Date;
  events: CalendarEvent[];
  getEventsForDate: (date: Date) => CalendarEvent[];
  onEventClick: (event: CalendarEvent) => void;
  onDateChange: (date: Date) => void;
}

const getEventColor = (type: CalendarEvent["type"]) => {
  switch (type) {
    case "care":
      return "mc-event-card-care";
    case "scheduled":
      return "mc-event-card-scheduled";
    case "measurement":
      return "mc-event-card-measurement";
    case "photo":
      return "mc-event-card-photo";
    default:
      return "mc-event-card-note";
  }
};

const getEventStatus = (event: CalendarEvent) =>
  event.type === "scheduled" ? "Scheduled" : "Completed";

const groupEventsByTime = (events: CalendarEvent[]) => {
  const grouped: Record<string, CalendarEvent[]> = {};

  for (const event of events) {
    const eventDate = event.entry ? new Date(event.entry.timestamp) : event.date;
    const roundedMinutes = Math.floor(eventDate.getMinutes() / 10) * 10;
    const time = `${eventDate.getHours().toString().padStart(2, "0")}:${roundedMinutes.toString().padStart(2, "0")}`;
    grouped[time] ||= [];
    grouped[time].push(event);
  }

  return Object.keys(grouped)
    .sort()
    .map((time) => ({
      time,
      events: grouped[time].sort((a, b) => {
        const aTime = a.entry
          ? new Date(a.entry.timestamp).getTime()
          : a.date.getTime();
        const bTime = b.entry
          ? new Date(b.entry.timestamp).getTime()
          : b.date.getTime();
        return aTime - bTime;
      }),
    }));
};

const AgendaPanel: Component<{
  date: Date;
  getEventsForDate: (date: Date) => CalendarEvent[];
  onEventClick: (event: CalendarEvent) => void;
}> = (props) => {
  const groupedEvents = createMemo(() =>
    groupEventsByTime(props.getEventsForDate(props.date)),
  );

  return (
    <div class="mc-agenda-panel">
      <Show
        when={groupedEvents().length > 0}
        fallback={
          <div class="mc-empty">
            <div class="mc-empty-title">No activities</div>
            <div class="mc-empty-sub">
              No plant care activities recorded for this day.
            </div>
          </div>
        }
      >
        <div class="mc-agenda-content">
          <For each={groupedEvents()}>
            {({ time, events }) => (
              <div class="mc-agenda-hour">
                <div class="mc-agenda-tick">
                  <span class="mc-agenda-tick-label">{time}</span>
                  <span class="mc-agenda-tick-line"></span>
                </div>

                <For each={events}>
                  {(event) => (
                    <button
                      type="button"
                      class={`mc-event-card ${getEventColor(event.type)}`}
                      onClick={() => props.onEventClick(event)}
                    >
                      <span class="mc-event-marker" aria-hidden="true"></span>
                      <div class="mc-event-info">
                        <div class="mc-event-title">
                          {event.entry
                            ? getActivityTitle(event.entry, event.plant)
                            : event.title}
                        </div>
                        <div class="mc-event-subtitle">
                          <span>{event.plant.name}</span>
                          <span class="mc-event-status">
                            {getEventStatus(event)}
                          </span>
                          <Show when={event.entry?.measurements?.length}>
                            <span class="font-medium ml-1">
                              {String(event.entry!.measurements![0].value)}
                            </span>
                          </Show>
                        </div>
                        <Show when={event.entry?.notes}>
                          <div class="mc-event-notes">
                            {String(event.entry!.notes)}
                          </div>
                        </Show>
                      </div>
                      <div class="mc-event-chevron">
                        <svg
                          class="h-4 w-4 text-gray-400"
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                        >
                          <path
                            stroke-linecap="round"
                            stroke-linejoin="round"
                            stroke-width={2}
                            d="M9 5l7 7-7 7"
                          />
                        </svg>
                      </div>
                    </button>
                  )}
                </For>
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
};

export const MobileDayEvents: Component<MobileDayEventsProps> = (props) => {
  let scrollRef: HTMLDivElement | undefined;
  let trackRef: HTMLDivElement | undefined;

  const adjacentDate = (offset: number) => {
    const date = new Date(props.selectedDate);
    date.setDate(date.getDate() + offset);
    return date;
  };

  const panelDates = createMemo(() => [
    adjacentDate(-1),
    adjacentDate(0),
    adjacentDate(1),
  ]);

  onMount(() => {
    if (!scrollRef || !trackRef) return;
    const scroll = scrollRef;
    const track = trackRef;
    const velocity = new VelocityTracker();
    const scheduleTrackX = makeTransformScheduler((x) => translateX(track, x));

    let width = scroll.offsetWidth;
    let tracking = false;
    let dragging = false;
    let animating = false;
    let pendingDirection: -1 | 0 | 1 = 0;
    let direction: "horizontal" | "vertical" | null = null;
    let startX = 0;
    let startY = 0;
    let currentX = 0;
    let transitionTimer: ReturnType<typeof setTimeout> | undefined;

    const sizePanels = () => {
      width = scroll.offsetWidth;
      track.style.width = `${width * 3}px`;
      for (const panel of track.children) {
        (panel as HTMLElement).style.width = `${width}px`;
      }
    };

    const centerTrack = () => {
      sizePanels();
      track.style.transition = "none";
      translateX(track, -width);
    };

    const clearTransition = () => {
      if (transitionTimer) clearTimeout(transitionTimer);
      transitionTimer = undefined;
      track.removeEventListener("transitionend", finishTransition);
    };

    const commitPendingSwipe = () => {
      if (!animating) return;
      const swipeDirection = pendingDirection;
      clearTransition();
      animating = false;
      pendingDirection = 0;
      if (swipeDirection !== 0) {
        props.onDateChange(adjacentDate(swipeDirection));
      }
      centerTrack();
    };

    function finishTransition() {
      commitPendingSwipe();
    }

    const animateTo = (targetX: number, swipeDirection: -1 | 0 | 1) => {
      clearTransition();
      animating = true;
      pendingDirection = swipeDirection;
      track.style.transition = SNAP_TRANSITION;
      translateX(track, targetX);
      track.addEventListener("transitionend", finishTransition);
      transitionTimer = setTimeout(finishTransition, 400);
    };

    const onTouchStart = (event: TouchEvent) => {
      commitPendingSwipe();
      scheduleTrackX.cancel();
      startX = event.touches[0].clientX;
      startY = event.touches[0].clientY;
      currentX = startX;
      velocity.start(startX);
      tracking = true;
      dragging = false;
      direction = null;
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!tracking) return;
      const x = event.touches[0].clientX;
      const y = event.touches[0].clientY;
      const dx = x - startX;
      const dy = y - startY;

      direction ||= detectDirection(dx, dy, 10);
      if (direction !== "horizontal") return;

      event.preventDefault();
      event.stopPropagation();
      dragging = true;
      currentX = x;
      velocity.update(x);
      track.style.transition = "none";
      scheduleTrackX(-width + dx);
    };

    const onTouchEnd = () => {
      if (!tracking) return;
      tracking = false;
      scheduleTrackX.cancel();
      if (!dragging || direction !== "horizontal") return;

      const dx = currentX - startX;
      const speed = velocity.velocity;
      let swipeDirection: -1 | 0 | 1 = 0;
      if (speed > FLING_THRESHOLD || dx > width * SWIPE_FRACTION) {
        swipeDirection = -1;
      } else if (speed < -FLING_THRESHOLD || dx < -width * SWIPE_FRACTION) {
        swipeDirection = 1;
      }

      animateTo(-width + -swipeDirection * width, swipeDirection);
    };

    const onTouchCancel = () => {
      tracking = false;
      dragging = false;
      scheduleTrackX.cancel();
      animateTo(-width, 0);
    };

    const resizeObserver = new ResizeObserver(() => {
      if (!tracking && !animating) centerTrack();
    });

    centerTrack();
    resizeObserver.observe(scroll);
    scroll.addEventListener("touchstart", onTouchStart, { passive: true });
    scroll.addEventListener("touchmove", onTouchMove, { passive: false });
    scroll.addEventListener("touchend", onTouchEnd);
    scroll.addEventListener("touchcancel", onTouchCancel);

    onCleanup(() => {
      clearTransition();
      scheduleTrackX.cancel();
      resizeObserver.disconnect();
      scroll.removeEventListener("touchstart", onTouchStart);
      scroll.removeEventListener("touchmove", onTouchMove);
      scroll.removeEventListener("touchend", onTouchEnd);
      scroll.removeEventListener("touchcancel", onTouchCancel);
    });
  });

  return (
    <div class="mc-agenda-scroll" ref={scrollRef}>
      <div class="mc-agenda-track" ref={trackRef}>
        <For each={panelDates()}>
          {(date) => (
            <AgendaPanel
              date={date}
              getEventsForDate={props.getEventsForDate}
              onEventClick={props.onEventClick}
            />
          )}
        </For>
      </div>
    </div>
  );
};
