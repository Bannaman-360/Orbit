import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { on: vi.fn() }, shell: { openExternal: vi.fn() } }));
import { linkAction } from './navigation';

const FILE = 'file:///Applications/Action%20Cam%20Editor.app/Contents/Resources/app.asar/out/renderer/index.html';
const DEV = 'http://localhost:5173/';

describe('window navigation', () => {
  it('lets the app reload its own page', () => {
    expect(linkAction(FILE, FILE)).toBe('stay');
    expect(linkAction(`${FILE}#x`, FILE)).toBe('stay');
    expect(linkAction('http://localhost:5173/index.html', DEV)).toBe('stay');
  });
  it('sends web links to the browser', () => {
    expect(linkAction('https://gopro.com/', FILE)).toBe('browser');
    expect(linkAction('http://example.com/a', DEV)).toBe('browser');
    expect(linkAction('mailto:help@example.com', FILE)).toBe('browser');
    expect(linkAction('https://gopro.com/', FILE, true)).toBe('browser');
  });
  it('never replaces the editor with a file or another page', () => {
    expect(linkAction('file:///Users/me/Movies/GS010004.360', FILE)).toBe('block');
    expect(linkAction('file:///C:/Users/me/Videos/GX010149.MP4', FILE)).toBe('block');
    expect(linkAction('http://localhost:5174/', DEV)).toBe('browser');
    expect(linkAction('javascript:alert(1)', FILE)).toBe('block');
    expect(linkAction('data:text/html,hi', FILE)).toBe('block');
    expect(linkAction('not a url', FILE)).toBe('block');
  });
  it('opens no second app window', () => {
    expect(linkAction(FILE, FILE, true)).toBe('block');
  });
});
