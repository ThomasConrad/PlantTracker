import type { Plant } from "@/types";
import type { components } from "@/types/api-generated";

type TrackingEntry = components["schemas"]["TrackingEntry"];

export function getCareTasksForEntry(entry: TrackingEntry, plant: Plant) {
  const taskIds = new Set(entry.careTaskIds || []);
  return plant.careTasks.filter((task) => taskIds.has(task.id));
}

export function getActivityTitle(entry: TrackingEntry, plant: Plant) {
  const careTasks = getCareTasksForEntry(entry, plant);
  const parts: string[] = [];

  if (careTasks.length > 0) {
    parts.push(careTasks.map((task) => task.name).join(" + "));
  }

  if (entry.measurements?.length) {
    parts.push(
      `${entry.measurements.length} measurement${entry.measurements.length === 1 ? "" : "s"}`,
    );
  }

  if (entry.photoIds?.length) {
    parts.push(
      `${entry.photoIds.length} photo${entry.photoIds.length === 1 ? "" : "s"}`,
    );
  }

  if (entry.notes && careTasks.length === 0) {
    parts.push("Note");
  }

  return parts.join(" · ") || "Activity";
}
