/** GCS resumable chunks must be multiples of 256 KiB (except the last). 8 MiB per request. */
export const CHUNK_BYTES = 32 * 256 * 1024;

function putChunk(
  url: string,
  blob: Blob,
  start: number,
  total: number,
  onProgress: (sent: number) => void,
) {
  return new Promise<number>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    const end = start + blob.size - 1;
    const last = end + 1 === total;
    xhr.setRequestHeader('Content-Range', `bytes ${start}-${end}/${last ? total : '*'}`);
    xhr.upload.onprogress = (e) => onProgress(start + e.loaded);
    xhr.onload = () =>
      xhr.status === 308 || (xhr.status >= 200 && xhr.status < 300)
        ? resolve(xhr.status)
        : reject(new Error(`upload failed: HTTP ${xhr.status}`));
    xhr.onerror = () => reject(new Error('network error during upload'));
    xhr.send(blob);
  });
}

/**
 * Sends a file straight to storage through a resumable session (PRD UP-1), in chunks, retrying
 * a failed chunk up to 3 times so a dropped connection resumes instead of restarting.
 */
export async function uploadFile(
  url: string,
  file: Blob,
  onProgress: (fraction: number) => void,
): Promise<void> {
  for (let start = 0; start < file.size; start += CHUNK_BYTES) {
    const chunk = file.slice(start, Math.min(file.size, start + CHUNK_BYTES));
    for (let attempt = 1; ; attempt++) {
      try {
        await putChunk(url, chunk, start, file.size, (sent) => onProgress(sent / file.size));
        break;
      } catch (err) {
        if (attempt >= 3) throw err;
        await new Promise((r) => setTimeout(r, 1000 * attempt));
      }
    }
  }
  onProgress(1);
}
