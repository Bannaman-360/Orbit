// Keeps every window on the app's own page. A web link opens in the rider's browser, and anything
// else that would replace the editor (a file dropped outside a drop area, a stray link, window.open)
// is stopped, so an edit in progress can't be lost to a page the app never meant to show.

import { app, shell, type WebContents } from 'electron';

export type LinkAction = 'stay' | 'browser' | 'block';

const page = (u: URL) => `${u.protocol}//${u.host}${u.pathname}`;

/** What to do when a window tries to go to `url` (or open it in a new window), given the app's own page. */
export function linkAction(url: string, appUrl: string, newWindow = false): LinkAction {
  let to: URL, own: URL;
  try { to = new URL(url); own = new URL(appUrl); } catch { return 'block'; }
  // The app's own page (a reload, or the dev server during development) may load in place.
  const ownPage = own.protocol === 'file:' ? to.protocol === 'file:' && page(to) === page(own) : to.origin === own.origin;
  if (ownPage) return newWindow ? 'block' : 'stay';
  if (to.protocol === 'https:' || to.protocol === 'http:' || to.protocol === 'mailto:') return 'browser';
  return 'block';
}

/** Applies `linkAction` to every window and web view the app ever makes. */
export function guardNavigation(appUrl: () => string, log: (msg: string) => void) {
  const handle = (url: string, newWindow: boolean): boolean => {
    const a = linkAction(url, appUrl(), newWindow);
    if (a === 'browser') void shell.openExternal(url).catch(() => log(`couldn't open ${url} in the browser`));
    else if (a === 'block') log(`stopped the window going to ${url.slice(0, 200)}`);
    return a === 'stay';
  };
  app.on('web-contents-created', (_e, wc: WebContents) => {
    wc.setWindowOpenHandler(({ url }) => { handle(url, true); return { action: 'deny' }; });
    wc.on('will-navigate', (e, url) => { if (!handle(url, false)) e.preventDefault(); });
    wc.on('will-attach-webview', (e) => e.preventDefault());
  });
}
