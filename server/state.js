// The single source of truth for what is on the TV. Nothing here acts by itself
// except the slideshow, and only after setSlideshow(true).
const DISPLAY_WAIT_MS = 5000;
export const MIN_INTERVAL = 5;
export const MAX_INTERVAL = 60;
export const PAGE_SIZES = [1, 2, 4, 6]; // each fills the tablet evenly

const realClock = { setTimeout, clearTimeout };

export class State {
  mode = 'manual';
  remoteLocked = false;
  currentId = null;
  intervalSeconds = 10;
  photosPerPage = 6;
  hiddenIds = new Set();
  #photos = [];
  #displayedId = null; // what the TV last said it is showing
  #timer = null;
  #clock;
  #save;
  #onChange;
  #saved = '';

  /** onChange({ photosChanged }) runs after every change. */
  constructor({ photos, saved, save = () => {}, onChange = () => {}, clock = realClock }) {
    this.#clock = clock;
    this.#save = save;
    this.#onChange = onChange;
    this.#photos = photos;
    if (Array.isArray(saved?.hiddenIds)) {
      this.hiddenIds = new Set(saved.hiddenIds.filter((id) => typeof id === 'string'));
    }
    if (isInterval(saved?.intervalSeconds)) this.intervalSeconds = saved.intervalSeconds;
    if (PAGE_SIZES.includes(saved?.photosPerPage)) this.photosPerPage = saved.photosPerPage;
    this.currentId = this.isVisible(saved?.currentId) ? saved.currentId : this.visible()[0]?.id ?? null;
    this.#saved = JSON.stringify(this.#persisted());
  }

  visible() {
    return this.#photos.filter((p) => !this.hiddenIds.has(p.id));
  }

  isVisible(id) {
    return !this.hiddenIds.has(id) && this.#photos.some((p) => p.id === id);
  }

  /** The visible photo one step away in library order, wrapping at both ends. */
  neighbour(step, from = this.currentId, photos = this.#photos) {
    const start = photos.findIndex((p) => p.id === from);
    if (start < 0) return this.visible()[0]?.id ?? null;
    for (let n = 1; n <= photos.length; n += 1) {
      const { id } = photos[(start + step * n + photos.length * n) % photos.length];
      if (this.isVisible(id)) return id;
    }
    return null;
  }

  show(id) {
    if (!this.isVisible(id)) return false;
    this.mode = 'manual';
    this.currentId = id;
    this.#changed();
    return true;
  }

  step(direction) {
    const id = this.neighbour(direction);
    return id !== null && this.show(id);
  }

  setSlideshow(on) {
    if (on === (this.mode === 'slideshow')) return;
    this.mode = on ? 'slideshow' : 'manual';
    this.#changed();
  }

  setLocked(on) {
    if (this.remoteLocked === on) return;
    this.remoteLocked = on;
    this.#onChange({ photosChanged: false }); // must not disturb a running slideshow's timing
  }

  setHidden(id, on) {
    if (!this.#photos.some((p) => p.id === id) || this.hiddenIds.has(id) === on) return;
    if (on) this.hiddenIds.add(id);
    else this.hiddenIds.delete(id);
    this.#keepCurrentVisible(this.#photos);
    this.#changed({ photosChanged: true });
  }

  setInterval(seconds) {
    if (!isInterval(seconds)) return false;
    this.intervalSeconds = seconds;
    this.#changed();
    return true;
  }

  /** How many photos the tablet shows at once. Does not touch the TV or the slideshow's timing. */
  setPhotosPerPage(count) {
    if (!PAGE_SIZES.includes(count)) return false;
    this.photosPerPage = count;
    this.#saveIfChanged();
    this.#onChange({ photosChanged: false });
    return true;
  }

  /** After a rescan, or when a photo turns out to be damaged. */
  setPhotos(photos) {
    const before = this.#photos;
    this.#photos = photos;
    this.#keepCurrentVisible(before);
    this.#changed({ photosChanged: true });
  }

  /** The TV reports what is on screen; the slideshow counts from that moment. */
  displayed(id) {
    if (id !== this.currentId || id === this.#displayedId) return;
    this.#displayedId = id;
    if (this.mode === 'slideshow') this.#startTimer();
  }

  tvGone() {
    this.#displayedId = null;
  }

  stop() {
    this.#clock.clearTimeout(this.#timer);
  }

  #keepCurrentVisible(order) {
    if (!this.isVisible(this.currentId)) this.currentId = this.neighbour(1, this.currentId, order);
  }

  #changed({ photosChanged = false } = {}) {
    if (this.#displayedId !== this.currentId) this.#displayedId = null;
    this.#startTimer();
    this.#saveIfChanged();
    this.#onChange({ photosChanged });
  }

  #saveIfChanged() {
    const text = JSON.stringify(this.#persisted());
    if (text !== this.#saved) {
      this.#saved = text;
      this.#save(this.#persisted());
    }
  }

  #startTimer() {
    this.#clock.clearTimeout(this.#timer);
    this.#timer = null;
    if (this.mode !== 'slideshow' || this.currentId === null) return;
    const wait = this.#displayedId === this.currentId ? 0 : DISPLAY_WAIT_MS;
    this.#timer = this.#clock.setTimeout(() => {
      this.currentId = this.neighbour(1);
      this.#changed();
    }, wait + this.intervalSeconds * 1000);
  }

  #persisted() {
    return {
      currentId: this.currentId,
      intervalSeconds: this.intervalSeconds,
      photosPerPage: this.photosPerPage,
      hiddenIds: [...this.hiddenIds],
    };
  }
}

function isInterval(n) {
  return Number.isInteger(n) && n >= MIN_INTERVAL && n <= MAX_INTERVAL;
}
