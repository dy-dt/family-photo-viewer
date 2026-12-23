# Developing the family photo viewer

`README.md` is for the host. Where it differs from this file, this file is current.

## Rules that must not break

1. **Nothing changes on the TV or tablet unless someone presses something.** The slideshow never starts by itself, including after a restart, reconnection or unlock. Exceptions: connection messages, actions by the host, and moving off a photo that turns out to be damaged.
2. **The server is the only source of truth.** Pages send requests and draw the state that comes back. The tablet may show a guess for up to 2.5 seconds, but the server's answer always wins.
3. **Never write to a photo folder.**
4. **Photo folders are chosen only on the laptop.** No route or socket message may add, remove or name a folder. `test/folders.test.js` checks this.
5. **Every permission is checked on the server.** Dimming a button is not a check.
6. **The PIN, photos and `data/` are never committed.**
7. **Relatives are elderly with poor eyesight.** On the tablet: text 24 px or larger, main buttons 80 px or taller, contrast 7:1, words on every button, and no menus, pop-ups, double taps or long presses. New settings belong on the admin page.
8. No framework, build step, CDN or other outside request. It must work with the internet down.

## Commands

| Command | Purpose |
|---|---|
| `npm test` | All automated tests, in a few seconds |
| `npm run test-photos` | Fill `test-photos/` with numbered pictures, including awkward and broken ones |
| `npm start -- --photos test-photos --data data/test` | Run with practice photos and separate settings |
| `npm run party` | Run for real: keeps the laptop awake, restarts after a crash |
| `npm run folders` | Choose photo folders, on the laptop only |

Always pass a separate `--data` when trying things out. Otherwise you change the host's real PIN, hidden photos and settings. If the host may be using the app, also pass another `--port`.

## Where things are

| File | Job |
|---|---|
| `server/index.js` | Command line, printed messages, watching for folder and network changes |
| `server/app.js` | Joins the parts together; HTTP routes. Tests start the app from here |
| `server/state.js` | What is on the TV, slideshow timing, saved settings. No I/O; the clock is injected |
| `server/sockets.js` | `/ws`: who may send what, and broadcasting |
| `server/library.js` | Finding, sorting and identifying photos; small copies |
| `server/folders.js` | The list of photo folders and the checks on new ones |
| `server/network.js` | Which addresses to listen on; client, `Host` and `Origin` checks |
| `server/auth.js` | PIN, lockout, sessions |
| `server/config.js` | Options, PIN file, safe JSON writing |
| `scripts/party.js` | Restarts the server if it crashes |
| `scripts/folders.js` | The `npm run folders` menu |
| `public/js/socket.js` | Reconnecting WebSocket used by all three pages |
| `public/js/shared.js` | Photo URLs, images that retry, full screen |
| `public/js/{remote,tv,admin}.js` | One per page |

Files in `data/`: `config.json` (PIN), `sessions.json` (hashes of sign-in tokens), `state.json` (current photo, speed, photos per page, hidden photos), `folders.json` (photo folders, once chosen), `cache/` (small copies, safe to delete).

## Messages

Pages connect to `/ws?role=tv|remote|admin`.

| Sender | Messages |
|---|---|
| Tablet (`remote`) | `show {id}`, `next`, `prev`, `slideshow {on}` |
| TV | `displayed {id}` |
| Admin | All of the tablet's, plus `lock {on}`, `hide {id, on}`, `interval {seconds}`, `perPage {count}`, `rescan`, `reload {role}` |
| Server | `state`, `photos`, `heartbeat`, `reload`, `rejected`, and `status` (admin only) |

- On connection the server sends `photos`, then `status` to admins, then `state`. The tablet relies on `photos` coming first.
- Hidden photos and file names go only to the admin.
- An admin socket without a valid session is closed with code 4401, which makes the page ask for the PIN.
- `rejected` means the command was refused, for example because the host has control.

## How to add things

**A setting the host can change** (`photosPerPage` is a complete example)
1. `state.js`: add the field, restore it with validation in the constructor, add a setter, and add it to `#persisted()`.
   - Use `#changed()` only if the slideshow countdown should restart. Otherwise call `#saveIfChanged()` and `#onChange()`, as `setPhotosPerPage` does.
2. `sockets.js`: add a validator to `ADMIN`, a case in `#handle`, and the value in `sendState()`.
3. `admin.html` and `admin.js`: add the control and draw it from `state`.
4. Use the value in `remote.js` or `tv.js`.
5. Tests: the rule in `state.test.js`, and the message in the "only admins can send admin commands" list in `server.test.js`.

**Another number of photos per page:** change all of these together: `PAGE_SIZES` in `state.js` and in `admin.js`, the slider's `max` in `admin.html`, a `#grid[data-count]` layout in `remote.css`, and `MAX_PER_PAGE` in `remote.js` if it is more than 6.

**A command for the tablet:** the same, but add it to `REMOTE`. It is then refused automatically while the host has control.

**A page or static file:** files in `public/css` and `public/js` are served automatically after a restart. A new page also needs a line in `PAGES` in `app.js`.

**A photo format:** update `EXTENSIONS`, `TYPES` and `skipReason` in `library.js`, and `PHOTO` in `folders.js`. Originals are sent as they are, so the browser must be able to show the format. That is why HEIC is not supported.

**A command-line option:** `parseOptions` and `USAGE` in `config.js`.

## Easy to get wrong

**TV page**
- Remove the old photo only when the fade has *finished*, not after a fixed time. A slow computer otherwise shows a flash of black.
- One `<img>` cannot be in two layers. For A, B, then A again, `place()` copies it, or the bottom layer goes black.
- `img.decode()` can wait for ever while a page is not being drawn, so it has a time limit.
- Dropping a photo cancels its download, which keeps the Wi-Fi free for the photo wanted now.

**Tablet page**
- It uses `pointerup`, not `click`, so taps from shaky hands still count. Under 45 px of movement is a tap; more is a swipe.
- A second press of the same button within 400 ms is ignored, except on photos.
- The grid changes page only on a press, a swipe, or Back and Next. If the list or page size changes, it stays near the same photos.

**Server**
- The slideshow countdown starts when the TV reports `displayed`, or after 5 seconds without a report.
- Photo IDs are hashes of the path. Photos in the main folder use the relative path; other folders include the folder's path. Changing this would lose the host's hidden photos.
- A folder that is unavailable during a rescan keeps its photos, so unplugging a USB stick does not disturb the TV.
- A rescan that finds nothing keeps the old list. Changing folders does not do this, so a removed folder really goes.
- Never choose addresses from the default route: the host's VPN would give the wrong one.
- Lists of static files are read at start, so restart the server after adding a file. Edits to existing files need only a page reload.

**Tests**
- Stop the app before deleting its folder. `helpers.js` cleans up in reverse order for this reason; use its `tempDir`, `startApp` and `connect`.

## Checking in a real browser

Automated tests do not cover the pages, so check any page change by eye:

- Sizes: tablet 1480 × 924 and 1280 × 800, admin 390 × 844, TV 3840 × 2160.
- Nothing cut off, no console errors, and no outside requests.
- A tap changes the TV, a swipe does not, and the last of several quick taps wins.
- Stop and restart the server: every page recovers untouched, with the slideshow off.
- Keep the TV page visible. In a hidden tab, fades and image decoding stall and look like bugs.

Firefox can be driven without a window using `firefox --headless --remote-debugging-port` and WebDriver BiDi, which includes real touch input.

## Not yet tested on real equipment

The real tablet, TV, phone and Wi-Fi, a real USB stick, closing the laptop lid, and app pinning or Guided Access. Update this list as they are checked.
