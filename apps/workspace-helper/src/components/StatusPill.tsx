import { STATUS_LABELS, type SlotStatusId } from "../types";

const CLASS: Record<SlotStatusId, string> = {
  active: "pill-active",
  opened: "pill-opened",
  never_opened: "pill-never",
  standby: "pill-standby",
};

export default function StatusPill({ status }: { status: SlotStatusId }) {
  return (
    <span className={`pill ${CLASS[status]}`}>
      <span className="dot" />
      {STATUS_LABELS[status]}
    </span>
  );
}
