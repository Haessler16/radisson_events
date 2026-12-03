
type DevToolsGuardOptions = {
  enabled: boolean;
  blockContextMenu: boolean;
  showWarning: boolean;
};

const DEFAULT_OPTIONS: DevToolsGuardOptions = {
  enabled: process.env.NODE_ENV === "production",
  blockContextMenu: true,
  showWarning: true,
};

const blockedShortcuts = (event: KeyboardEvent) => {
  const key = event.key.toLowerCase();

  // Windows / Linux
  const windowsShortcuts =
    event.key === "F12" ||
    (event.ctrlKey &&
      event.shiftKey &&
      ["i", "j", "c"].includes(key));

  // macOS
  const macShortcuts =
    event.metaKey &&
    event.altKey &&
    ["i", "j", "c"].includes(key);

  return windowsShortcuts || macShortcuts;
};

export function installDevToolsGuard(
  options: Partial<DevToolsGuardOptions> = {},
) {
  if (typeof window === "undefined") return () => { };

  const config = { ...DEFAULT_OPTIONS, ...options };

  if (!config.enabled) return () => { };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (!blockedShortcuts(event)) return;

    event.preventDefault();
    event.stopPropagation();

    if (config.showWarning) {
      console.warn(
        "Radisson Events: Esta acción está deshabilitada en la aplicación.",
      );
    }
  };

  const handleContextMenu = (event: MouseEvent) => {
    if (!config.blockContextMenu) return;

    event.preventDefault();
  };

  window.addEventListener("keydown", handleKeyDown, true);

  if (config.blockContextMenu) {
    window.addEventListener("contextmenu", handleContextMenu, true);
  }

  return () => {
    window.removeEventListener("keydown", handleKeyDown, true);
    window.removeEventListener("contextmenu", handleContextMenu, true);
  };
}
