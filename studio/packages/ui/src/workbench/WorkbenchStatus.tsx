import { useEffect, useRef, useState } from "react";
import type { SessionStatus } from "@amo-studio/protocol";
import { SESSION_LOOK } from "../lib/status.js";

export function WorkbenchStatus({ status }: { status: SessionStatus | null }) {
  const previous = useRef(status);
  const [completion, setCompletion] = useState(false);
  useEffect(() => {
    const before = previous.current;
    previous.current = status;
    if (status === "completed" && before && before !== "completed") {
      setCompletion(true);
      const timer = window.setTimeout(() => setCompletion(false), 550);
      return () => window.clearTimeout(timer);
    }
    setCompletion(false);
  }, [status]);
  const label = status ? SESSION_LOOK[status].label : "无会话";
  return (
    <span
      className="wb-state"
      data-state={status ?? "none"}
      data-completion={completion || undefined}
      aria-label={label}
      title={label}
    />
  );
}
