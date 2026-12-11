import { getSupabaseConfig, isSupabaseConfigured } from './config.js';

let clientInstance = null;
let cachedConfigSig = '';
const signedUrlCache = new Map(); // path -> { url, expiresAt }

export function getSupabaseClient() {
  if (!isSupabaseConfigured()) {
    return null;
  }
  if (!window.supabase || typeof window.supabase.createClient !== 'function') {
    throw new Error('Supabase SDK failed to load. Check your network connection.');
  }

  const { url, anonKey } = getSupabaseConfig();
  const sig = `${url}|${anonKey}`;

  if (!clientInstance || cachedConfigSig !== sig) {
    clientInstance = window.supabase.createClient(url, anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
    cachedConfigSig = sig;
    signedUrlCache.clear();
  }

  return clientInstance;
}

export function resetSupabaseClient() {
  clientInstance = null;
  cachedConfigSig = '';
  signedUrlCache.clear();
}

export function clearSignedUrlCache() {
  signedUrlCache.clear();
}

/**
 * Resolves private bucket signed URLs in batch with in-memory TTL caching.
 */
export async function getSignedUrls(paths = [], expiresInSeconds = 3600) {
  const client = getSupabaseClient();
  if (!client || !paths.length) return {};

  const { bucket } = getSupabaseConfig();
  const now = Date.now();
  const result = {};
  const missing = [];

  for (const path of paths) {
    if (!path) continue;
    const cached = signedUrlCache.get(path);
    if (cached && cached.expiresAt - now > 120_000) {
      result[path] = cached.url;
    } else if (!missing.includes(path)) {
      missing.push(path);
    }
  }

  if (missing.length > 0) {
    // Batch in chunks of 100 to stay well within API limits
    for (let i = 0; i < missing.length; i += 100) {
      const slice = missing.slice(i, i + 100);
      const { data, error } = await client.storage.from(bucket).createSignedUrls(slice, expiresInSeconds);
      if (error) {
        console.warn('Signed URL batch error:', error.message);
        continue;
      }
      for (const entry of data || []) {
        if (entry?.signedUrl && entry?.path) {
          signedUrlCache.set(entry.path, {
            url: entry.signedUrl,
            expiresAt: now + expiresInSeconds * 1000,
          });
          result[entry.path] = entry.signedUrl;
        }
      }
    }
  }

  return result;
}

export async function getSignedUrl(path, expiresInSeconds = 3600, downloadName = null) {
  const client = getSupabaseClient();
  if (!client || !path) return null;
  const { bucket } = getSupabaseConfig();

  if (!downloadName) {
    const map = await getSignedUrls([path], expiresInSeconds);
    if (map[path]) return map[path];
  }

  const options = downloadName ? { download: downloadName } : undefined;
  const { data, error } = await client.storage.from(bucket).createSignedUrl(path, expiresInSeconds, options);
  if (error) throw error;
  return data?.signedUrl || null;
}

/**
 * Uploads a Blob/File to the private Supabase bucket with genuine byte-level progress.
 * Uses TUS resumable protocol for files > 6 MB (ideal for large videos),
 * and XHR upload progress for smaller files.
 */
export function uploadFileWithProgress({ file, objectPath, contentType, onProgress }) {
  const client = getSupabaseClient();
  if (!client) {
    return {
      promise: Promise.reject(new Error('Supabase is not configured.')),
      abort: () => {},
    };
  }

  const { url, anonKey, bucket } = getSupabaseConfig();
  let abortImpl = () => {};

  const promise = (async () => {
    const { data: sessionData, error: sessionErr } = await client.auth.getSession();
    if (sessionErr || !sessionData?.session?.access_token) {
      throw new Error('Authentication session expired. Please sign in again.');
    }
    const token = sessionData.session.access_token;

    // Use TUS resumable upload for files larger than 6 MB when tus-js-client is available
    const useTus = file.size > 6 * 1024 * 1024 && window.tus && typeof window.tus.Upload === 'function';

    if (useTus) {
      return new Promise((resolve, reject) => {
        const upload = new window.tus.Upload(file, {
          endpoint: `${url}/storage/v1/upload/resumable`,
          retryDelays: [0, 2000, 5000, 10000],
          headers: {
            authorization: `Bearer ${token}`,
            apikey: anonKey,
            'x-upsert': 'false',
          },
          uploadDataDuringCreation: true,
          removeFingerprintOnSuccess: true,
          chunkSize: 6 * 1024 * 1024, // Supabase Storage TUS requires 6 MB chunks
          metadata: {
            bucketName: bucket,
            objectName: objectPath,
            contentType: contentType || file.type || 'application/octet-stream',
            cacheControl: '3600',
          },
          onError(err) {
            reject(err);
          },
          onProgress(bytesUploaded, bytesTotal) {
            if (onProgress && bytesTotal > 0) {
              onProgress(bytesUploaded, bytesTotal);
            }
          },
          onSuccess() {
            if (onProgress) onProgress(file.size, file.size);
            resolve({ path: objectPath });
          },
        });

        abortImpl = () => {
          try {
            upload.abort(true);
          } catch {
            // ignore
          }
        };

        upload.findPreviousUploads().then((previousUploads) => {
          if (previousUploads.length) {
            upload.resumeFromPreviousUpload(previousUploads[0]);
          }
          upload.start();
        }).catch(() => {
          upload.start();
        });
      });
    }

    // Standard authenticated XHR upload for <= 6 MB files with real progress events
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const encodedPath = objectPath
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/');

      xhr.open('POST', `${url}/storage/v1/object/${encodeURIComponent(bucket)}/${encodedPath}`, true);
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.setRequestHeader('apikey', anonKey);
      xhr.setRequestHeader('x-upsert', 'false');
      xhr.setRequestHeader('Content-Type', contentType || file.type || 'application/octet-stream');

      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && onProgress) {
          onProgress(evt.loaded, evt.total);
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          if (onProgress) onProgress(file.size, file.size);
          resolve({ path: objectPath });
        } else {
          let message = `Upload failed (${xhr.status})`;
          try {
            const parsed = JSON.parse(xhr.responseText);
            message = parsed.message || parsed.error || message;
          } catch {
            // ignore
          }
          reject(new Error(message));
        }
      };

      xhr.onerror = () => reject(new Error('Network error during file upload.'));
      xhr.onabort = () => reject(new Error('Upload cancelled.'));

      abortImpl = () => xhr.abort();
      xhr.send(file);
    });
  })();

  return {
    promise,
    abort: () => abortImpl(),
  };
}
