// Key names as the rider's keyboard shows them: ⌘ ⌥ ⌫ on a Mac, Ctrl, Alt and Delete on Windows.
// Use these in hints and tooltips rather than writing the Mac symbols out.

export const IS_MAC = typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('mac');

/** The key held for shortcuts and free dragging: ⌘ on a Mac, Ctrl elsewhere. */
export const MOD_KEY = IS_MAC ? '⌘' : 'Ctrl';
/** ⌥ on a Mac, Alt elsewhere. */
export const ALT_KEY = IS_MAC ? '⌥' : 'Alt';
/** The key that deletes the selected item (Backspace and Delete both work). */
export const DEL_KEY = IS_MAC ? '⌫' : 'Delete';

interface Mods { metaKey: boolean; ctrlKey: boolean }
/** ⌘ held on a Mac, Ctrl held elsewhere (the Windows key never counts). */
export const modHeld = (e: Mods) => (IS_MAC ? e.metaKey : e.ctrlKey);
/** Ctrl-click on a Mac, which is a right-click there and should not also start a drag. */
export const macCtrlClick = (e: Mods) => IS_MAC && e.ctrlKey;
