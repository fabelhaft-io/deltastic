/** Saves a blob the browser's way - a download, nothing leaves the machine. */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // the download has started from the URL by then
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
