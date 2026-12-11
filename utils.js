// Utility helpers for MY VAULT

export function formatBytes(bytes = 0) {
  const num = Number(bytes) || 0;
  if (num <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(num) / Math.log(1024)), units.length - 1);
  const val = num / Math.pow(1024, i);
  return `${val >= 100 || i === 0 ? val.toFixed(0) : val.toFixed(2)} ${units[i]}`;
}

export function formatDate(isoString) {
  if (!isoString) return '—';
  const d = new Date(isoString);
  return d.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function formatDateTime(isoString) {
  if (!isoString) return '—';
  const d = new Date(isoString);
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDuration(seconds) {
  const total = Math.round(Number(seconds) || 0);
  if (!total) return '0:00';
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function sanitizeFileName(name) {
  return (name || 'file')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 140);
}

export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getInitials(name, email) {
  const source = (name || email || 'MV').trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export function showToast(message, type = 'info', durationMs = 3600) {
  const stack = document.getElementById('toastStack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(-6px)';
    el.style.transition = 'all 220ms ease';
    setTimeout(() => el.remove(), 240);
  }, durationMs);
}

export function openModal(html, onBind) {
  const backdrop = document.getElementById('modalBackdrop');
  const card = document.getElementById('modalCard');
  card.innerHTML = html;
  backdrop.classList.remove('hidden');

  const close = () => {
    backdrop.classList.add('hidden');
    card.innerHTML = '';
  };

  backdrop.onclick = (e) => {
    if (e.target === backdrop) close();
  };

  if (onBind) onBind(card, close);
  return close;
}

export function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    openModal(
      `
      <div class="modal-header">
        <h3>${escapeHtml(title)}</h3>
      </div>
      <p style="font-size: 0.9rem; color: var(--text-secondary); line-height: 1.55;">${escapeHtml(message)}</p>
      <div class="modal-actions">
        <button type="button" id="confirmCancelBtn" class="btn btn-secondary">Cancel</button>
        <button type="button" id="confirmAcceptBtn" class="btn ${danger ? 'btn-danger' : 'btn-primary'}">${escapeHtml(confirmLabel)}</button>
      </div>
      `,
      (card, close) => {
        card.querySelector('#confirmCancelBtn').onclick = () => {
          close();
          resolve(false);
        };
        card.querySelector('#confirmAcceptBtn').onclick = () => {
          close();
          resolve(true);
        };
      }
    );
  });
}

export function extractImageDimensions(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const dims = { width: img.naturalWidth || null, height: img.naturalHeight || null };
      URL.revokeObjectURL(url);
      resolve(dims);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve({ width: null, height: null });
    };
    img.src = url;
  });
}

/**
 * Generates a JPEG thumbnail Blob and reads video dimensions & duration in-browser.
 * Gracefully returns null thumbnail if the codec is unsupported by the current browser.
 */
export function extractVideoMetadataAndThumbnail(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;

    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({ width: null, height: null, duration: null, thumbnailBlob: null });
    }, 8000);

    video.onloadeddata = () => {
      const seekTarget = Math.min(1, (video.duration || 0) * 0.15);
      try {
        video.currentTime = Number.isFinite(seekTarget) ? seekTarget : 0;
      } catch {
        clearTimeout(timer);
        finish({
          width: video.videoWidth || null,
          height: video.videoHeight || null,
          duration: Number.isFinite(video.duration) ? Math.round(video.duration) : null,
          thumbnailBlob: null,
        });
      }
    };

    video.onseeked = () => {
      clearTimeout(timer);
      try {
        const w = video.videoWidth || 640;
        const h = video.videoHeight || 360;
        const maxW = 640;
        const scale = Math.min(1, maxW / w);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(w * scale));
        canvas.height = Math.max(1, Math.round(h * scale));
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(
          (blob) => {
            finish({
              width: video.videoWidth || null,
              height: video.videoHeight || null,
              duration: Number.isFinite(video.duration) ? Math.round(video.duration) : null,
              thumbnailBlob: blob || null,
            });
          },
          'image/jpeg',
          0.8
        );
      } catch {
        finish({
          width: video.videoWidth || null,
          height: video.videoHeight || null,
          duration: Number.isFinite(video.duration) ? Math.round(video.duration) : null,
          thumbnailBlob: null,
        });
      }
    };

    video.onerror = () => {
      clearTimeout(timer);
      finish({ width: null, height: null, duration: null, thumbnailBlob: null });
    };

    video.src = url;
  });
}
