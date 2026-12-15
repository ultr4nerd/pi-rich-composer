# pi-rich-composer

A better prompt editor for [pi](https://pi.dev): live markdown highlighting, list and code-block editing that behaves like a real editor, and Claude Code-style `[Image #N]` attachments.

![pi-rich-composer: markdown highlighting and an image chip in pi's composer](https://raw.githubusercontent.com/ultr4nerd/pi-rich-composer/main/docs/screenshot.png)

## Features

**Markdown while you type**
- Headings, **bold**, *italic*, ~~strike~~, `code`, links, URLs, quotes, tables and task lists are highlighted using your pi theme's markdown colors.
- Lists and quotes continue on a new line; an empty item ends the list (or outdents it one level).
- Typing ```` ``` ```` (or ```` ```ts ````) and Enter closes the block and puts the cursor inside. Inside a block, Enter adds a line and keeps the indentation; on the closing fence, Enter sends. Pasted text and messages recalled from history are never trapped: Enter sends them.

**Images, Claude Code-style**
- Drop image files into the terminal, paste their paths, or press Ctrl+V with an image on the clipboard: they become `[Image #N]` chips.
- Only a paste that is nothing but image paths becomes chips. Pasting `cp shot.png public/` stays text.
- The image is read right away, so temp files (clipboard images, macOS screenshot thumbnails) can disappear without breaking the attachment.
- A chip is one unit: Backspace, Delete, arrows and undo treat it as a single character, and word motions (Ctrl+W, Alt+B/F/D) as a single word.
- On send, chips are numbered `#1..#k` in the order they appear and carry their path (`[Image #1: /Users/me/shot.png]`), so the model knows which file each image is. Images that can't be read are sent as `[image unavailable: shot.png: …]` instead.
- `/image path.png [more paths]` attaches files by path.

**Small things**
- Double Esc clears the composer when pi is idle.
- With [pi-tool-ledger](https://github.com/ultr4nerd/pi-tool-ledger), Ctrl+O cycles its tool rows collapsed → preview → full.

## Keys

| Key | Where | Does |
|---|---|---|
| Enter | after an opening ```` ``` ```` | closes the block, cursor inside |
| Enter | inside a closed code block | new line, same indentation |
| Enter | anywhere else (incl. an unclosed block) | send, as usual |
| Shift+Enter | in a list or quote | new item (`- `, `2.`, `- [ ]`, `> `); on an empty item, ends the list |
| Tab / Backspace | right after an empty list marker | indent / outdent the item |
| Ctrl+V | image on the clipboard | `[Image #N]` chip |
| Esc Esc | text in the composer, pi idle | clear it |

## Install

```bash
pi install npm:pi-rich-composer
# or from GitHub
pi install git:github.com/ultr4nerd/pi-rich-composer
```

Then run `/reload` or restart pi.

## Settings

Optional, under `richComposer` in `~/.pi/agent/settings.json` (or a project's `.pi/settings.json`). Applied on the next session or `/reload`.

```json
{
  "richComposer": {
    "markdown": true,
    "fenceEnter": true,
    "images": true,
    "imagePaths": true,
    "maxImageMB": 20,
    "doubleEscClear": true
  }
}
```

| Key | Default | |
|---|---|---|
| `markdown` | `true` | Highlighting, list/quote continuation and list indenting |
| `fenceEnter` | `true` | The code-block Enter behaviour above; `false` makes Enter always send |
| `images` | `true` | `[Image #N]` chips; `false` leaves pasted paths as text |
| `imagePaths` | `true` | Include each image's path when sending (never for clipboard temp files) |
| `maxImageMB` | `20` | Larger images are not attached |
| `doubleEscClear` | `true` | Esc Esc clears the composer |

## Compatibility

- **pi 1.10**, interactive terminal (TUI). In print / RPC mode only `/image` and the chip handling on send run.
- **macOS and Linux** are tested. Windows paths (`C:\…`, `file:///C:/…`) are recognized but untested.
- Images: PNG, JPEG, GIF and WebP (what pi can send). Other formats stay text.
- **One composer at a time.** pi has a single editor slot. pi-rich-composer warns when it replaces an editor set by another extension (vim modes, autopair…); the one loaded last wins, so keep one of them.
- pi-rich-composer extends pi-tui's editor and relies on a few of its internals. On start it checks they exist; if a pi update changed them it stays off and tells you, instead of breaking the editor. Any error while handling a key falls back to pi's default behaviour.
- A `[Image #N]` recalled from history (↑) after sending is plain text: an attachment is released once its message is sent. Likewise, a queued message that pi hands back to the editor (dequeue, abort) comes back as sent text, without its images.

## Development

```bash
npm install
npm run check        # typecheck + tests (node:test, property tests with @anomaly/tear)
npm run screenshot   # docs/screenshot.png from the real editor
pi -e ./src/index.ts
```

## License

MIT
