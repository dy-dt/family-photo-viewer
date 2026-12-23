// A WebSocket that looks after itself: it reconnects for ever and notices silent failures.
const SILENCE_MS = 25_000;
const CONNECT_MS = 8_000;

/**
 * onMessage(message) runs for each server message, onStatus(connected) when the connection
 * comes or goes, and onClosed(code) when the server closes it.
 */
export function connect(role, { onMessage, onStatus = () => {}, onClosed = () => {} }) {
  let socket = null;
  let connected = false;
  let watchdog = 0;
  let retryTimer = 0;
  let delay = 1000;
  let lastHeard = 0;

  function setConnected(on) {
    if (connected === on) return;
    connected = on;
    onStatus(on);
  }

  function lose(code) {
    clearTimeout(watchdog);
    clearTimeout(retryTimer);
    const old = socket;
    socket = null;
    try { old?.close(); } catch { /* already closed */ }
    setConnected(false);
    if (onClosed(code) === false) return; // the page will call reconnect() itself
    retryTimer = setTimeout(open, delay);
    delay = Math.min(delay + 1000, 5000);
  }

  function open() {
    clearTimeout(retryTimer);
    const mine = new WebSocket(`ws://${location.host}/ws?role=${role}`);
    socket = mine;
    const expect = (ms) => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => { if (socket === mine) lose(); }, ms);
    };
    expect(CONNECT_MS);
    mine.onmessage = (event) => {
      if (socket !== mine) return;
      lastHeard = Date.now();
      delay = 1000;
      expect(SILENCE_MS);
      setConnected(true);
      onMessage(JSON.parse(event.data));
    };
    mine.onclose = (event) => { if (socket === mine) lose(event.code); };
  }

  // Timers stop while a device sleeps, so check straight away when it wakes.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && connected && Date.now() - lastHeard > SILENCE_MS) lose();
  });

  open();
  return {
    /** Returns false if it could not be sent. Nothing is ever queued to happen later. */
    send(message) {
      if (!connected || socket?.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify(message));
      return true;
    },
    reconnect() {
      delay = 1000;
      if (!socket) open();
    },
  };
}
