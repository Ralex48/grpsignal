import {
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import type { SlotView } from "../types";

export function moveGroupId(groupIds: string[], fromId: string, toId: string): string[] {
  const fromIndex = groupIds.indexOf(fromId);
  const toIndex = groupIds.indexOf(toId);
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) {
    return groupIds;
  }
  const next = [...groupIds];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

type DragState = "dragging" | "over" | null;
type SlotCardAttributes = HTMLAttributes<HTMLElement> & { "data-slot-group-id": string };

interface SlotReorderOptions {
  activeSlots: SlotView[];
  standbySlots: SlotView[];
  reorderSlots: (groupIds: string[]) => Promise<void>;
  setNotice: (text: string | null) => void;
}

export function useSlotReorder({
  activeSlots,
  standbySlots,
  reorderSlots,
  setNotice,
}: SlotReorderOptions) {
  const [draggingGroupId, setDraggingGroupId] = useState<string | null>(null);
  const [overGroupId, setOverGroupId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const activeIds = activeSlots.map((slot) => slot.groupId);
  const standbyIds = standbySlots.map((slot) => slot.groupId);
  const activeIdsRef = useRef(activeIds);
  const standbyIdsRef = useRef(standbyIds);
  const draggingRef = useRef<string | null>(null);
  const overRef = useRef<string | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  activeIdsRef.current = activeIds;
  standbyIdsRef.current = standbyIds;

  function resetDrag() {
    draggingRef.current = null;
    overRef.current = null;
    pointerIdRef.current = null;
    setDraggingGroupId(null);
    setOverGroupId(null);
  }

  function releasePointerCapture(element: HTMLElement, pointerId: number | null) {
    if (pointerId !== null && element.hasPointerCapture(pointerId)) {
      element.releasePointerCapture(pointerId);
    }
  }

  function groupIdAtPoint(event: PointerEvent<HTMLElement>): string | null {
    const element = document.elementFromPoint(event.clientX, event.clientY);
    const card = element?.closest<HTMLElement>("[data-slot-group-id]");
    const groupId = card?.dataset.slotGroupId || null;
    return groupId && activeIdsRef.current.includes(groupId) ? groupId : null;
  }

  async function dropOn(sourceId: string | null, targetId: string | null) {
    if (!sourceId || !targetId || sourceId === targetId) {
      resetDrag();
      return;
    }
    const reorderedActiveIds = moveGroupId(activeIdsRef.current, sourceId, targetId);
    if (reorderedActiveIds === activeIdsRef.current) {
      resetDrag();
      return;
    }
    setBusy(true);
    try {
      await reorderSlots([...reorderedActiveIds, ...standbyIdsRef.current]);
      setNotice("Workspace order saved.");
    } catch (error) {
      setNotice(`Reorder failed: ${String(error)}`);
    } finally {
      setBusy(false);
      resetDrag();
    }
  }

  function moveByKeyboard(event: KeyboardEvent<HTMLButtonElement>, sourceId: string) {
    const activeIds = activeIdsRef.current;
    const index = activeIds.indexOf(sourceId);
    const delta =
      event.key === "ArrowUp" || event.key === "ArrowLeft"
        ? -1
        : event.key === "ArrowDown" || event.key === "ArrowRight"
          ? 1
          : 0;
    if (!delta || index < 0) {
      return;
    }
    const targetId = activeIds[index + delta];
    if (!targetId) {
      return;
    }
    event.preventDefault();
    void dropOn(sourceId, targetId);
  }

  function propsForSlot(view: SlotView): {
    state: DragState;
    cardProps: SlotCardAttributes;
    handleProps: ButtonHTMLAttributes<HTMLButtonElement>;
  } {
    const disabled = busy || view.standby || activeSlots.length < 2;
    const disabledTitle = busy
      ? "Saving order..."
      : view.standby
        ? "Only active cards can be reordered."
        : "Add another active card to reorder.";
    const state: DragState =
      draggingGroupId === view.groupId ? "dragging" : overGroupId === view.groupId ? "over" : null;

    return {
      state,
      cardProps: {
        "data-slot-group-id": view.groupId,
      },
      handleProps: {
        disabled,
        title: disabled ? disabledTitle : "Drag to reorder",
        onPointerDown: (event) => {
          if (disabled || draggingRef.current) {
            event.preventDefault();
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          draggingRef.current = view.groupId;
          overRef.current = null;
          pointerIdRef.current = event.pointerId;
          event.currentTarget.setPointerCapture(event.pointerId);
          setDraggingGroupId(view.groupId);
          setOverGroupId(null);
        },
        onPointerMove: (event) => {
          const sourceId = draggingRef.current;
          if (disabled || !sourceId || pointerIdRef.current !== event.pointerId) return;
          event.preventDefault();
          const targetId = groupIdAtPoint(event);
          const nextOver = targetId && targetId !== sourceId ? targetId : null;
          overRef.current = nextOver;
          setOverGroupId(nextOver);
        },
        onPointerUp: (event) => {
          if (pointerIdRef.current !== event.pointerId) return;
          const sourceId = draggingRef.current;
          const targetId = overRef.current || groupIdAtPoint(event);
          releasePointerCapture(event.currentTarget, event.pointerId);
          void dropOn(sourceId, targetId);
        },
        onPointerCancel: (event) => {
          if (pointerIdRef.current !== event.pointerId) return;
          releasePointerCapture(event.currentTarget, event.pointerId);
          resetDrag();
        },
        onKeyDown: (event) => {
          if (disabled) return;
          if (event.key === "Escape") {
            event.preventDefault();
            releasePointerCapture(event.currentTarget, pointerIdRef.current);
            resetDrag();
            return;
          }
          moveByKeyboard(event, view.groupId);
        },
      },
    };
  }

  return { propsForSlot };
}
