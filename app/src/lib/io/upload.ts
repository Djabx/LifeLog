import { t } from '../i18n/index.svelte';

/** Sends a file as the body of a POST (with the progress of the upload) and reads the JSON answer. */
export function uploadFile<T>(
  url: string,
  file: Blob,
  onprogress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => e.lengthComputable && onprogress(e.loaded / e.total);
    xhr.onerror = () => reject(new Error(t('upload.network')));
    xhr.onabort = () => reject(new Error('aborted'));
    xhr.onload = () => {
      let body: { error?: string } = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body as T);
      else reject(new Error(body.error ?? xhr.statusText));
    };
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(file);
  });
}
