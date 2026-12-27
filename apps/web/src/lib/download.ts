/**
 * Trigger a browser download for an authenticated same-origin URL.
 * The session cookie travels with the navigation; no token is put in URLs.
 */
export function triggerDownload(url: string, filename?: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  if (filename) anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  window.requestAnimationFrame(() => anchor.remove());
}

/** Open an authenticated same-origin file URL in a new tab (PDF preview etc.). */
export function openInNewTab(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer');
}
