import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerEditor } from "./editor.ts";
import { registerImages } from "./images.ts";
import { resolveSettings, SETTINGS_KEY } from "./settings.ts";

/**
 * pi-rich-composer: a better prompt editor for pi.
 * - editor.ts   — the composer component: markdown editing, atomic image chips, double-Esc clears.
 * - markdown.ts — live markdown highlighting + list/fence editing helpers (pure).
 * - images.ts   — Claude Code-style `[Image #N]` attachments (drag & drop, Ctrl+V, /image).
 * - settings.ts — `richComposer` settings.
 *
 * Optional: with pi-tool-ledger installed, Ctrl+O cycles its collapsed → preview → full levels.
 */
export default function richComposer(pi: ExtensionAPI) {
  const getSettings = () => {
    try {
      return resolveSettings((pi.getSettings() as Record<string, unknown> | undefined)?.[SETTINGS_KEY]);
    } catch {
      return resolveSettings(undefined);
    }
  };
  registerImages(pi, getSettings);
  registerEditor(pi, getSettings);
}
