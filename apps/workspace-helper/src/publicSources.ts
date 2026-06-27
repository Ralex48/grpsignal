import type { Group, GroupSourceId, SlotView } from "./types";

export const PUBLIC_SOURCE_KIND: GroupSourceId = "telegram";
export const PUBLIC_SOURCE_LABEL = "Telegram";
export const PUBLIC_GROUP_LABEL = "Telegram group";

export function isPublicSourceKind(sourceKind: string | null | undefined): boolean {
  return (sourceKind ?? PUBLIC_SOURCE_KIND) === PUBLIC_SOURCE_KIND;
}

export function publicGroups(groups: Group[]): Group[] {
  return groups.filter((group) => {
    if (group.source) return isPublicSourceKind(group.source);
    return group.url.toLowerCase().includes("web.telegram.org/");
  });
}

export function publicSlots(slots: SlotView[]): SlotView[] {
  return slots.filter((slot) => isPublicSourceKind(slot.sourceKind));
}
