// --- Shared Single IntersectionObserver for Chat Viewport Media Management ---
// Uses ONE shared observer across the entire chat window rather than one observer
// per message row, allowing off-screen <audio> decoders and animated GIF bitmaps
// to release memory while keeping layout dimensions intact.

type VisibilityCallback = (isVisible: boolean) => void;

const elementCallbacks = new WeakMap<Element, VisibilityCallback>();
const strictElementCallbacks = new WeakMap<Element, VisibilityCallback>();
let sharedObserver: IntersectionObserver | null = null;
let sharedStrictObserver: IntersectionObserver | null = null;
let cachedObserverCtor: typeof IntersectionObserver | null = null;
let cachedStrictObserverCtor: typeof IntersectionObserver | null = null;

function getSharedViewportObserver(): IntersectionObserver | null {
  if (typeof window === 'undefined' || typeof IntersectionObserver === 'undefined') {
    return null;
  }
  if (!sharedObserver || cachedObserverCtor !== IntersectionObserver) {
    try {
      cachedObserverCtor = IntersectionObserver;
      sharedObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const cb = elementCallbacks.get(entry.target);
            if (cb) {
              cb(entry.isIntersecting);
            }
          }
        },
        {
          // Pre-activate media ~1.5 screens before it enters view so scrolling stays seamless
          rootMargin: '650px 0px',
          threshold: 0,
        }
      );
    } catch {
      cachedObserverCtor = null;
      sharedObserver = null;
      return null;
    }
  }
  return sharedObserver;
}

function getSharedStrictViewportObserver(): IntersectionObserver | null {
  if (typeof window === 'undefined' || typeof IntersectionObserver === 'undefined') {
    return null;
  }
  if (!sharedStrictObserver || cachedStrictObserverCtor !== IntersectionObserver) {
    try {
      cachedStrictObserverCtor = IntersectionObserver;
      sharedStrictObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const cb = strictElementCallbacks.get(entry.target);
            if (cb) {
              cb(entry.isIntersecting);
            }
          }
        },
        {
          rootMargin: '0px',
          threshold: 0,
        }
      );
    } catch {
      cachedStrictObserverCtor = null;
      sharedStrictObserver = null;
      return null;
    }
  }
  return sharedStrictObserver;
}

export function __resetViewportObserverForTests(): void {
  if (sharedObserver) {
    try { sharedObserver.disconnect(); } catch {}
  }
  if (sharedStrictObserver) {
    try { sharedStrictObserver.disconnect(); } catch {}
  }
  sharedObserver = null;
  sharedStrictObserver = null;
  cachedObserverCtor = null;
  cachedStrictObserverCtor = null;
}

function observeWithSharedObserver(
  element: Element | null,
  callback: VisibilityCallback,
  getObserver: () => IntersectionObserver | null,
  callbacksMap: WeakMap<Element, VisibilityCallback>
): () => void {
  if (!element) return () => {};
  const observer = getObserver();
  if (!observer) {
    callback(true);
    return () => {};
  }
  callbacksMap.set(element, callback);
  try {
    observer.observe(element);
  } catch {
    callbacksMap.delete(element);
    callback(true);
    return () => {};
  }
  return () => {
    callbacksMap.delete(element);
    try {
      observer.unobserve(element);
    } catch {}
  };
}

/**
 * Observes whether `element` is within (or near) the browser viewport.
 * Falls back to `true` immediately when IntersectionObserver is unavailable (SSR / jsdom).
 */
export function observeViewportVisibility(
  element: Element | null,
  callback: VisibilityCallback
): () => void {
  return observeWithSharedObserver(element, callback, getSharedViewportObserver, elementCallbacks);
}

/**
 * Observes exact viewport visibility (`rootMargin: '0px'`) using one shared observer.
 * Falls back to `true` immediately when IntersectionObserver is unavailable (SSR / jsdom).
 */
export function observeStrictViewportVisibility(
  element: Element | null,
  callback: VisibilityCallback
): () => void {
  return observeWithSharedObserver(element, callback, getSharedStrictViewportObserver, strictElementCallbacks);
}
