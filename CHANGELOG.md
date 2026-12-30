# Changelog

## 0.1.1

- Supports pi 1.11, which replaced the editor's `buildVisualLineMap` with `getVisualLayout`. pi 1.10 still works.

## 0.1.0

First public release (previously the private `pi-qol` extension).

- Markdown highlighting and list / quote / code-block editing in the composer. Enter after a typed opening fence closes the block; unclosed, pasted or recalled blocks never trap Enter.
- `[Image #N]` chips from drops, pasted paths, Ctrl+V and `/image`. A chip is one unit for cursor movement, deletion, word motions and undo. Only pastes made entirely of image paths become chips.
- Sent chips are renumbered and carry their path; unreadable images are explained instead of dropped. A chip's attachment is released when its message is sent (ids are never reused); chips deleted from a draft are evicted once more than 40 images or 200 MB are held.
- Settings under `richComposer`: `markdown`, `fenceEnter`, `images`, `imagePaths`, `maxImageMB`, `doubleEscClear`.
- Checks pi-tui internals on start and stays off if they changed; key-handling errors fall back to pi's behaviour.
- Exit words (`exit`, `quit`, …) were dropped: use `npm:@pi-plugins/exit`.
