import { BLEND_STATUS_LABELS, type BlendStatus } from "@tobacco/shared";
import { Badge } from "@tobacco/ui";

/** Draft grey, waiting amber, approved blue, being picked amber, collected and sent green, cancelled red. */
export function blendTone(status: BlendStatus): "neutral" | "warning" | "primary" | "success" | "danger" {
  switch (status) {
    case "PENDING_APPROVAL":
    case "PICKING":
      return "warning";
    case "APPROVED":
      return "primary";
    case "COLLECTED":
    case "DISPATCHED":
      return "success";
    case "CANCELLED":
      return "danger";
    default:
      return "neutral";
  }
}

export function BlendStatusBadge({ status }: { status: BlendStatus }) {
  return <Badge tone={blendTone(status)} dot data-testid="blend-status">{BLEND_STATUS_LABELS[status]}</Badge>;
}
