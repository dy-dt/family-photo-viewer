# Family Photo Viewer

Many of us look forward to sharing our photos with family on the TV during holidays; however, many relatives often struggle to interact with the technology in an efficient manner.
Therefore, I built this project, an application which displays photos to your TV, selected from a tablet with a very, very easy GUI; don't worry, you can have all the bells and whistles on an admin panel on your phone.
All you need is a device to run the server and serve photos, a tablet (or phone) for the relatives to tap away at, and a phone for your admin panel.
The easy GUI is designed to be entirely self-explanatory, religiously displays what's going on, limits features to prevent errors, and never does anything without the user asking (aside from admin control) so no one gets confused and thinks the technology is alive.

Relatives tap a photo on a tablet and it appears on the TV. You run it from a laptop on your home Wi-Fi, and it needs no internet connection.

Nothing on the TV changes unless someone presses something.

## Setting up

### 1. Install and start (on the laptop with the photos)

1. Install Node.js 22 or newer: `sudo dnf install nodejs`
2. In this folder, run `npm install`. This is the only step that needs the internet.
3. Make a folder called `photos` here and copy your photos into it. Subfolders are fine. Use JPEG, PNG or WebP. HEIC photos from iPhones must be converted to JPEG first.
4. Run `npm run party`. This also keeps the laptop awake, even with the lid closed, and restarts the app if it crashes.
5. Keep that window open. It shows the web addresses, your **admin PIN**, how many photos were found, and any files it skipped.

The app never changes anything in the photo folder.

### Adding a USB stick or another folder

You can only do this on this laptop, never from the tablet, the admin page or the network.

1. Plug in the USB stick and open it once in Files.
2. In this folder, run `npm run folders`.
3. Type the letter beside the stick. For any other folder, drag it into the window and press Enter.
4. Press Enter alone to finish.

If the app is already running, the new photos appear on the tablet within a few seconds and the TV does not change. To stop using a folder, run the same command and type its number.

Leave the stick plugged in while the app is running. Without it, its photos cannot be shown in full quality. If you plug it back in, press **Rescan photo folder** on the admin page.

### 2. Open the pages

Use the addresses printed when the app starts. They look like this:

| Device | Address |
|---|---|
| Tablet | `http://192.168.1.20:8000/` |
| TV laptop | `http://192.168.1.20:8000/tv` |
| Your phone | `http://192.168.1.20:8000/admin` |

If two sets are printed, one is for the cable and one is for Wi-Fi. Either works. Use the cable one if the cable will stay plugged in.

The PIN stays the same every time. It is also saved in `data/config.json`.

### 3. TV laptop

1. Connect it to the TV with HDMI.
2. In the display settings, choose **3840 × 2160** and set the scale to 100%.
3. Turn off automatic suspend and screen blanking, and keep it plugged in.
4. Turn on Do Not Disturb.
5. Open the `/tv` address and press **F11** for full screen.

### 4. Tablet

1. Join the home Wi-Fi, **not** the guest Wi-Fi.
2. Plug it in, and set the screen timeout to the longest choice.
3. Turn on Do Not Disturb.
4. Open the tablet address and tap once to fill the screen.
5. Lock it to this page: **app pinning** on Android (Settings → Security), or **Guided Access** on iPad (Settings → Accessibility).

## On the day

1. Laptop plugged in, and `npm run party` running.
2. TV on the right input, showing a photo full screen.
3. Tablet plugged in, full screen and pinned.
4. Your phone's admin page says **TV connected** and **Tablet connected**.
5. Tap one photo on the tablet, see it on the TV, and hand the tablet over.

**Take control** on the admin page pauses the tablet. Press **Give back control** when you finish, or the tablet stays paused.

If someone struggles to see the photos on the tablet, move **Photos on each tablet page** on the admin page from 6 down to 4, 2 or 1. The TV does not change, and the choice is remembered.

## Fixing problems

**The tablet says "Reconnecting, please wait…" or the page will not open**
1. Check that the laptop is awake and `npm run party` is still running.
2. Check that the tablet is on the home Wi-Fi, not the guest one.
3. If the laptop uses a VPN, its kill switch may be blocking the tablet. Allow local network (LAN) connections in the VPN app, or disconnect the VPN.
4. The laptop's address may have changed. Look for a new one in its window and open that on the tablet and TV.

**The tablet says "The TV is not connected"**
1. Wake the TV laptop and check its Wi-Fi.
2. Open the `/tv` address again and press F11.

**The TV is black or says "no signal"**
1. Wake the TV and choose the right HDMI input.
2. Wake the TV laptop, then turn off its suspend and screen blanking.
3. On the admin page, check that the photos are not all hidden.

**A photo is missing**
1. On the admin page, open the **skipped files** list to see why.
2. Check whether the photo is hidden. If so, press **Unhide**.
3. If you have just added it, press **Rescan photo folder**.
4. If it is on a USB stick, check that the stick is plugged in.

**The laptop went to sleep**
1. Wake it. The pages reconnect by themselves within about 30 seconds.
2. Start the app with `npm run party`, not `npm start`, so it stays awake.

After a restart the same photo comes back and the slideshow is off. Press **PLAY SLIDESHOW** to start it again.

## Good to know

- Anyone on your home Wi-Fi can open the tablet page and see the photos that are not hidden. Photos can include the place they were taken.
- Options: `--photos <folder>`, `--port <number>`, `--host <address>`, `--data <folder>`. Example: `npm run party -- --port 8001`
- To test changes: `npm test`. To make practice photos: `npm run test-photos`, then `npm start -- --photos test-photos --data data/test`
