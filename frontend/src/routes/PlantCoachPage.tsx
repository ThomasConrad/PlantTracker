import { Component, createEffect, Show } from "solid-js";
import { A, useParams } from "@solidjs/router";
import { plantsStore } from "@/stores/plants";
import { LoadingSpinner } from "@/components/ui/LoadingSpinner";
import { CoachChat } from "@/components/plants/CoachChat";

export const PlantCoachPage: Component = () => {
  const params = useParams();

  createEffect(() => {
    if (params.id) {
      plantsStore.loadPlant(params.id);
    }
  });

  const plant = () => plantsStore.selectedPlant;

  return (
    <div class="flex flex-col h-full min-h-0 overflow-hidden bg-white">
      {/* Compact header */}
      <div class="flex-shrink-0 flex items-center gap-2 px-3 py-2 border-b border-gray-100">
        <A
          href={`/plants/${params.id}`}
          class="p-1 rounded-lg hover:bg-gray-100 transition-colors"
        >
          <svg
            class="w-5 h-5 text-gray-500"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              d="M15 19l-7-7 7-7"
            />
          </svg>
        </A>
        <Show when={plant()}>
          <span class="text-sm font-medium text-gray-900 truncate">
            {plant()!.name}
          </span>
          <span class="text-xs text-gray-400">Coach</span>
        </Show>
      </div>

      {/* Chat */}
      <Show
        when={plant() && !plantsStore.loading}
        fallback={
          <div class="flex-1 flex items-center justify-center">
            <LoadingSpinner size="lg" />
          </div>
        }
      >
        <CoachChat plantId={params.id} plantName={plant()!.name} />
      </Show>
    </div>
  );
};
