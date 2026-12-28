import {
  Component,
  createMemo,
  createSignal,
  For,
  onMount,
  Show,
} from "solid-js";
import { useNavigate } from "@solidjs/router";
import { Portal } from "solid-js/web";
import { apiClient } from "@/api/client";
import { coachApi, type CoachMessage } from "@/api/coach";
import { Button, Modal, ModalBody, ModalHeader } from "@/components/ui";
import type { components } from "@/types/api";

type HealthHearts = components["schemas"]["HealthHearts"];

interface HealthNudge {
  action: string;
  why: string;
}

const extractHealthNudges = (messages: CoachMessage[]): HealthNudge[] => {
  const latestHealthMessage = [...messages]
    .reverse()
    .find(
      (message) =>
        message.role === "assistant" && message.content.includes("Nudge:"),
    );
  if (!latestHealthMessage) return [];

  return latestHealthMessage.content
    .split("\n")
    .map((line) => line.match(/^Nudge:\s*(.*?)\s+Why:\s*(.+)$/))
    .filter((match): match is RegExpMatchArray => match !== null)
    .map((match) => ({ action: match[1], why: match[2] }));
};

interface Props {
  plantId: string;
  class?: string;
}

export const PlantHearts: Component<Props> = (props) => {
  const [hearts, setHearts] = createSignal<HealthHearts | null>(null);
  const [showDetails, setShowDetails] = createSignal(false);
  const [nudges, setNudges] = createSignal<HealthNudge[] | null>(null);
  const navigate = useNavigate();

  onMount(async () => {
    try {
      const data = await apiClient.request<HealthHearts>(
        `/coach/plants/${props.plantId}/health`,
      );
      setHearts(data);
    } catch {
      // Silently fail — hearts are supplementary
    }
  });

  const healthLabel = createMemo(() => {
    const value = hearts()?.hearts ?? 0;
    if (value >= 5) return "Full health";
    if (value >= 4) return "Mostly healthy";
    if (value >= 3) return "Needs attention";
    if (value >= 2) return "Poor health";
    return "Critical health";
  });

  const openDetails = async (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setShowDetails(true);
    if (nudges() !== null) return;

    try {
      const response = await coachApi.getMessages(props.plantId);
      setNudges(extractHealthNudges(response.messages));
    } catch {
      setNudges([]);
    }
  };

  const openCoach = () => {
    setShowDetails(false);
    navigate(`/plants/${props.plantId}/coach`);
  };

  const renderHearts = () => {
    const h = hearts();
    if (!h) return null;

    const full = Math.floor(h.hearts);
    const hasHalf = h.hearts % 1 >= 0.5;
    const empty = 5 - full - (hasHalf ? 1 : 0);

    const tooltip = `${h.reasoning} (${h.hearts}/5)`;

    return (
      <button
        type="button"
        class={`inline-flex items-center gap-px rounded-md focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-2 ${props.class || ""}`}
        title={tooltip}
        aria-label={`Plant health: ${h.hearts} out of 5 hearts. Click for details.`}
        onClick={openDetails}
      >
        {"❤️".repeat(full)}
        {hasHalf ? "💛" : ""}
        {"🤍".repeat(empty)}
      </button>
    );
  };

  return (
    <Show when={hearts()}>
      {renderHearts()}
      <Portal>
        <Modal
          open={showDetails()}
          onClose={() => setShowDetails(false)}
          size="md"
          class="mx-2 flex max-h-[calc(100dvh-10rem)] flex-col overflow-hidden rounded-xl sm:mx-4"
        >
          <ModalHeader
            showCloseButton
            onClose={() => setShowDetails(false)}
            class="p-3 sm:p-4"
          >
            <div class="flex items-center gap-2.5">
              <span class="text-lg" aria-hidden="true">
                {"❤️".repeat(Math.floor(hearts()!.hearts))}
              </span>
              <div>
                <h2 class="text-base font-semibold text-gray-900 dark:text-white">
                  {hearts()!.hearts}/5 hearts
                </h2>
                <p class="text-xs text-gray-500 dark:text-gray-400">
                  {healthLabel()}
                </p>
              </div>
            </div>
          </ModalHeader>

          <ModalBody class="min-h-0 flex-1 overflow-y-auto p-4 space-y-4">
            <Button
              size="sm"
              variant="outline"
              class="w-full"
              onClick={openCoach}
            >
              Open coach
            </Button>

            <section>
              <h3 class="text-sm font-semibold uppercase tracking-wide text-gray-700 dark:text-gray-200">
                What seems wrong
              </h3>
              <p class="mt-2 text-sm leading-relaxed text-gray-600 dark:text-gray-300 whitespace-pre-wrap">
                {hearts()!.reasoning}
              </p>
            </section>

            <section class="rounded-lg border border-primary-100 bg-primary-50 p-4 dark:border-primary-900 dark:bg-primary-950/40">
              <h3 class="text-sm font-semibold uppercase tracking-wide text-gray-700 dark:text-gray-200">
                What can be done
              </h3>
              <Show
                when={nudges() !== null}
                fallback={
                  <p class="mt-2 text-sm text-gray-500 dark:text-gray-400">
                    Loading coach recommendations...
                  </p>
                }
              >
                <Show
                  when={nudges()!.length > 0}
                  fallback={
                    <p class="mt-2 text-sm leading-relaxed text-gray-600 dark:text-gray-300">
                      Open the coach to get practical recommendations based on
                      this documented health evidence.
                    </p>
                  }
                >
                  <div class="mt-3 space-y-3">
                    <For each={nudges()!}>
                      {(nudge) => (
                        <div>
                          <p class="text-sm font-semibold leading-relaxed text-gray-900 dark:text-white">
                            {nudge.action}
                          </p>
                          <p class="mt-1 text-sm leading-relaxed text-gray-600 dark:text-gray-300">
                            Why: {nudge.why}
                          </p>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </Show>
            </section>

            <Show when={hearts()!.scoredAt}>
              <p class="text-xs text-gray-400">
                Last assessed{" "}
                {new Date(hearts()!.scoredAt!).toLocaleDateString()}
              </p>
            </Show>
          </ModalBody>
        </Modal>
      </Portal>
    </Show>
  );
};
