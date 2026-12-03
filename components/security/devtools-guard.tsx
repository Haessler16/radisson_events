
"use client";

import { useEffect } from "react";
import { installDevToolsGuard } from "@/lib/security/devtools-guard";

export function DevToolsGuard() {
  useEffect(() => {
    return installDevToolsGuard({
      enabled: process.env.NODE_ENV === "production",
      blockContextMenu: true,
      showWarning: true,
    });
  }, []);

  return null;
}
