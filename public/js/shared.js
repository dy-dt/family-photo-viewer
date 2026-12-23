// Small helpers used by more than one page.

export const photoUrl = (photo, size) => `/photo/${photo.id}/${size}?v=${photo.v}`;

/** Show a small copy in an <img>, trying again until it loads or something else is wanted. */
export function setImage(img, url) {
  if (img.dataset.url === url) return;
  clearTimeout(img.retry);
  img.dataset.url = url;
  img.classList.remove('loaded');
  if (!url) {
    img.removeAttribute('src');
    return;
  }
  img.onload = () => img.classList.add('loaded');
  img.onerror = () => {
    img.retry = setTimeout(() => { if (img.dataset.url === url) img.src = url; }, 3000);
  };
  img.src = url;
}

/** Ask for full screen. Must be called from a tap or click; being refused is fine. */
export function goFullScreen() {
  if (document.fullscreenElement || document.webkitFullscreenElement) return;
  const root = document.documentElement;
  try {
    (root.requestFullscreen ?? root.webkitRequestFullscreen)?.call(root, { navigationUI: 'hide' })?.catch?.(() => {});
  } catch { /* not supported */ }
}
