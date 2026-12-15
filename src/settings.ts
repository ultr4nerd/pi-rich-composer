/** `richComposer` in pi's settings.json (global or project). Every key is optional. */
export interface ComposerSettings {
  /** Live markdown highlighting plus list / quote continuation and list indenting. */
  markdown: boolean;
  /** Enter inside a closed ``` block adds a line; Enter after an opening ``` closes the block. */
  fenceEnter: boolean;
  /** `[Image #N]` chips from drops, pasted paths, Ctrl+V and /image. */
  images: boolean;
  /** Sent chips carry the file path (`[Image #1: /path/shot.png]`) so the model knows the file. */
  imagePaths: boolean;
  /** Images larger than this are not attached. */
  maxImageMB: number;
  /** Pressing Esc twice quickly clears the composer when pi is idle. */
  doubleEscClear: boolean;
}

export const DEFAULTS: ComposerSettings = {
  markdown: true,
  fenceEnter: true,
  images: true,
  imagePaths: true,
  maxImageMB: 20,
  doubleEscClear: true,
};

export const SETTINGS_KEY = "richComposer";

export function resolveSettings(raw: unknown): ComposerSettings {
  const s = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const bool = (key: keyof ComposerSettings) => (typeof s[key] === "boolean" ? (s[key] as boolean) : (DEFAULTS[key] as boolean));
  const max = typeof s.maxImageMB === "number" && Number.isFinite(s.maxImageMB) && s.maxImageMB > 0 ? s.maxImageMB : DEFAULTS.maxImageMB;
  return {
    markdown: bool("markdown"),
    fenceEnter: bool("fenceEnter"),
    images: bool("images"),
    imagePaths: bool("imagePaths"),
    maxImageMB: max,
    doubleEscClear: bool("doubleEscClear"),
  };
}
