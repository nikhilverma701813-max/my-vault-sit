import { insertMediaRecord, requireUser } from '../api.js';
import { uploadFileWithProgress } from '../supabaseClient.js';
import {
  escapeHtml,
  extractImageDimensions,
  extractVideoMetadataAndThumbnail,
  formatBytes,
  sanitizeFileName,
  showToast,
} from '../utils.js';

export function createUploadManager({ getQuotaInfo, getActiveAlbumId, getFamilyId, onUploadSuccess }) {
  const drawer = document.getElementById('uploadDrawer');
  const drawerTitle = document.getElementById('uploadDrawerTitle');
  const listEl = document.getElementById('uploadList');
  const closeBtn = document.getElementById('closeUploadDrawerBtn');

  closeBtn.onclick = () => drawer.classList.add('hidden');

  let activeCount = 0;

  function updateDrawerHeader() {
    drawerTitle.textContent =
      activeCount > 0 ? `Uploading ${activeCount} file(s)…` : 'Upload Queue Complete';
  }

  function createQueueRow(file) {
    const row = document.createElement('div');
    row.className = 'upload-item';
    row.innerHTML = `
      <div class="upload-item-top">
        <span class="upload-item-name" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</span>
        <span class="upload-pct" style="color: var(--gold); font-weight: 600;">0%</span>
      </div>
      <div class="upload-progress-track">
        <div class="upload-progress-bar"></div>
      </div>
      <div class="upload-item-status">
        <span class="upload-status-text">Preparing…</span>
        <button type="button" class="link-btn upload-cancel-btn" style="font-size: 0.72rem;">Cancel</button>
      </div>
    `;
    listEl.prepend(row);
    return {
      row,
      pctEl: row.querySelector('.upload-pct'),
      barEl: row.querySelector('.upload-progress-bar'),
      statusEl: row.querySelector('.upload-status-text'),
      cancelBtn: row.querySelector('.upload-cancel-btn'),
    };
  }

  async function processFiles(fileList, forcedType = null) {
    const files = Array.from(fileList || []).filter((f) => {
      const isImage = f.type.startsWith('image/');
      const isVideo = f.type.startsWith('video/');
      if (forcedType === 'photo') return isImage;
      if (forcedType === 'video') return isVideo;
      return isImage || isVideo;
    });

    if (!files.length) {
      showToast('Please select valid photo or video files.', 'error');
      return;
    }

    let user;
    try {
      user = await requireUser();
    } catch (err) {
      showToast(err.message, 'error');
      return;
    }

    const familyId = getFamilyId ? getFamilyId() : null;
    if (!familyId) {
      showToast('Join or create a Family Workspace before uploading.', 'error');
      return;
    }

    const { usedBytes, quotaBytes } = getQuotaInfo ? getQuotaInfo() : { usedBytes: 0, quotaBytes: Infinity };
    const batchBytes = files.reduce((acc, f) => acc + (f.size || 0), 0);
    if (usedBytes + batchBytes > quotaBytes) {
      showToast(
        `Not enough available storage. Need ${formatBytes(batchBytes)}, available ${formatBytes(Math.max(0, quotaBytes - usedBytes))}.`,
        'error',
        5000
      );
      return;
    }

    drawer.classList.remove('hidden');
    const albumId = getActiveAlbumId ? getActiveAlbumId() : null;

    const tasks = files.map(async (file) => {
      activeCount += 1;
      updateDrawerHeader();
      const ui = createQueueRow(file);
      let cancelled = false;
      let currentUploadHandle = null;

      ui.cancelBtn.onclick = () => {
        cancelled = true;
        if (currentUploadHandle) currentUploadHandle.abort();
        ui.statusEl.textContent = 'Cancelled';
        ui.cancelBtn.remove();
      };

      try {
        const isVideo = file.type.startsWith('video/');
        const mediaType = isVideo ? 'video' : 'photo';
        const itemUuid = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
        const safeName = sanitizeFileName(file.name);
        const objectPath = `${familyId}/media/${itemUuid}-${safeName}`;

        let width = null;
        let height = null;
        let durationSeconds = null;
        let thumbnailPath = null;

        if (isVideo) {
          ui.statusEl.textContent = 'Generating video thumbnail…';
          const meta = await extractVideoMetadataAndThumbnail(file);
          width = meta.width;
          height = meta.height;
          durationSeconds = meta.duration;

          if (meta.thumbnailBlob && !cancelled) {
            const thumbObjPath = `${familyId}/thumbnails/${itemUuid}.jpg`;
            const thumbHandle = uploadFileWithProgress({
              file: meta.thumbnailBlob,
              objectPath: thumbObjPath,
              contentType: 'image/jpeg',
            });
            try {
              await thumbHandle.promise;
              thumbnailPath = thumbObjPath;
            } catch (thumbErr) {
              console.warn('Thumbnail upload skipped:', thumbErr?.message);
            }
          }
        } else {
          const dims = await extractImageDimensions(file);
          width = dims.width;
          height = dims.height;
        }

        if (cancelled) return;

        ui.statusEl.textContent = `0 B / ${formatBytes(file.size)}`;
        currentUploadHandle = uploadFileWithProgress({
          file,
          objectPath,
          contentType: file.type || (isVideo ? 'video/mp4' : 'image/jpeg'),
          onProgress: (uploaded, total) => {
            const pct = total > 0 ? Math.min(100, Math.round((uploaded / total) * 100)) : 0;
            ui.pctEl.textContent = `${pct}%`;
            ui.barEl.style.width = `${pct}%`;
            ui.statusEl.textContent = `${formatBytes(uploaded)} / ${formatBytes(total)}`;
          },
        });

        await currentUploadHandle.promise;
        if (cancelled) return;

        ui.statusEl.textContent = 'Saving vault metadata…';
        await insertMediaRecord({
          family_id: familyId,
          album_id: albumId,
          media_type: mediaType,
          file_name: file.name,
          storage_path: objectPath,
          thumbnail_path: thumbnailPath,
          mime_type: file.type,
          size_bytes: file.size,
          width,
          height,
          duration_seconds: durationSeconds,
        });

        ui.pctEl.textContent = '100%';
        ui.barEl.style.width = '100%';
        ui.statusEl.textContent = 'Encrypted & stored in cloud';
        ui.statusEl.style.color = 'var(--success)';
        ui.cancelBtn.remove();

        if (onUploadSuccess) await onUploadSuccess();
      } catch (err) {
        if (!cancelled) {
          ui.statusEl.textContent = err.message || 'Upload failed';
          ui.statusEl.style.color = 'var(--danger)';
          ui.cancelBtn.remove();
          showToast(`Upload failed for ${file.name}: ${err.message}`, 'error');
        }
      } finally {
        activeCount = Math.max(0, activeCount - 1);
        updateDrawerHeader();
      }
    });

    await Promise.allSettled(tasks);
  }

  return {
    processFiles,
  };
}
