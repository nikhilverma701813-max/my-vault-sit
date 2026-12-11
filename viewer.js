import {
  downloadMediaItem,
  getMediaPlaybackUrl,
  softDeleteMedia,
  toggleFavorite,
} from '../api.js';
import { confirmDialog, formatBytes, formatDateTime, showToast } from '../utils.js';

export function createViewers({ onDataChanged }) {
  // Photo Lightbox elements
  const photoViewer = document.getElementById('photoViewer');
  const photoStage = document.getElementById('photoStage');
  const photoImg = document.getElementById('photoViewerImg');
  const photoTitle = document.getElementById('photoViewerTitle');
  const photoMeta = document.getElementById('photoViewerMeta');
  const zoomPctLabel = document.getElementById('zoomPctLabel');
  const zoomInBtn = document.getElementById('zoomInBtn');
  const zoomOutBtn = document.getElementById('zoomOutBtn');
  const zoomResetBtn = document.getElementById('zoomResetBtn');
  const viewerPrevBtn = document.getElementById('viewerPrevBtn');
  const viewerNextBtn = document.getElementById('viewerNextBtn');
  const viewerFavBtn = document.getElementById('viewerFavBtn');
  const viewerDownloadBtn = document.getElementById('viewerDownloadBtn');
  const viewerDeleteBtn = document.getElementById('viewerDeleteBtn');
  const closePhotoViewerBtn = document.getElementById('closePhotoViewerBtn');

  // Video Player elements
  const videoViewer = document.getElementById('videoViewer');
  const videoPlayerEl = document.getElementById('videoPlayerEl');
  const videoTitle = document.getElementById('videoViewerTitle');
  const videoMeta = document.getElementById('videoViewerMeta');
  const videoPlayPauseBtn = document.getElementById('videoPlayPauseBtn');
  const videoFullscreenBtn = document.getElementById('videoFullscreenBtn');
  const videoDownloadBtn = document.getElementById('videoDownloadBtn');
  const videoDeleteBtn = document.getElementById('videoDeleteBtn');
  const closeVideoViewerBtn = document.getElementById('closeVideoViewerBtn');

  let photoList = [];
  let photoIndex = 0;
  let zoomScale = 1;
  let panX = 0;
  let panY = 0;
  let isDragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let touchStartX = 0;
  let activeVideoItem = null;

  function applyTransform() {
    if (zoomScale <= 1) {
      panX = 0;
      panY = 0;
      photoImg.classList.remove('zoomed');
    } else {
      photoImg.classList.add('zoomed');
    }
    photoImg.style.transform = `translate3d(${panX}px, ${panY}px, 0) scale(${zoomScale})`;
    zoomPctLabel.textContent = `${Math.round(zoomScale * 100)}%`;
  }

  function setZoom(nextScale) {
    zoomScale = Math.min(4, Math.max(1, Number(nextScale.toFixed(2))));
    applyTransform();
  }

  function updatePhotoFavButton(item) {
    viewerFavBtn.style.color = item.is_favorite ? 'var(--gold)' : '';
    viewerFavBtn.style.borderColor = item.is_favorite ? 'var(--gold)' : '';
  }

  async function renderCurrentPhoto() {
    const item = photoList[photoIndex];
    if (!item) return;

    zoomScale = 1;
    panX = 0;
    panY = 0;
    applyTransform();

    photoTitle.textContent = item.file_name;
    const dims = item.width && item.height ? ` • ${item.width}×${item.height}` : '';
    photoMeta.textContent = `${formatBytes(item.size_bytes)}${dims} • ${formatDateTime(item.created_at)}`;
    updatePhotoFavButton(item);

    viewerPrevBtn.style.visibility = photoList.length > 1 ? 'visible' : 'hidden';
    viewerNextBtn.style.visibility = photoList.length > 1 ? 'visible' : 'hidden';

    photoImg.alt = item.file_name;
    if (item.thumbUrl) {
      photoImg.src = item.thumbUrl;
    }

    try {
      const fullUrl = await getMediaPlaybackUrl(item);
      if (fullUrl && photoList[photoIndex]?.id === item.id) {
        photoImg.src = fullUrl;
      }
    } catch (err) {
      showToast(err.message || 'Could not load full photo.', 'error');
    }
  }

  function openPhoto(list, startIndex = 0) {
    if (!list.length) return;
    photoList = list;
    photoIndex = Math.max(0, Math.min(startIndex, list.length - 1));
    photoViewer.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    renderCurrentPhoto();
  }

  function closePhotoViewer() {
    photoViewer.classList.add('hidden');
    photoImg.src = '';
    document.body.style.overflow = '';
  }

  function stepPhoto(delta) {
    if (photoList.length <= 1) return;
    photoIndex = (photoIndex + delta + photoList.length) % photoList.length;
    renderCurrentPhoto();
  }

  // Photo controls
  zoomInBtn.onclick = () => setZoom(zoomScale + 0.35);
  zoomOutBtn.onclick = () => setZoom(zoomScale - 0.35);
  zoomResetBtn.onclick = () => setZoom(1);
  viewerPrevBtn.onclick = () => stepPhoto(-1);
  viewerNextBtn.onclick = () => stepPhoto(1);
  closePhotoViewerBtn.onclick = closePhotoViewer;

  photoImg.ondblclick = () => {
    setZoom(zoomScale > 1 ? 1 : 2);
  };

  photoStage.addEventListener(
    'wheel',
    (e) => {
      if (photoViewer.classList.contains('hidden')) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.25 : -0.25;
      setZoom(zoomScale + delta);
    },
    { passive: false }
  );

  // Pan when zoomed (mouse)
  photoImg.addEventListener('mousedown', (e) => {
    if (zoomScale <= 1) return;
    isDragging = true;
    dragStartX = e.clientX - panX;
    dragStartY = e.clientY - panY;
  });

  window.addEventListener('mousemove', (e) => {
    if (!isDragging) return;
    panX = e.clientX - dragStartX;
    panY = e.clientY - dragStartY;
    applyTransform();
  });

  window.addEventListener('mouseup', () => {
    isDragging = false;
  });

  // Touch swipe (when 1x) or pan (when zoomed)
  photoStage.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    touchStartX = e.touches[0].clientX;
    if (zoomScale > 1) {
      isDragging = true;
      dragStartX = e.touches[0].clientX - panX;
      dragStartY = e.touches[0].clientY - panY;
    }
  });

  photoStage.addEventListener('touchmove', (e) => {
    if (!isDragging || e.touches.length !== 1 || zoomScale <= 1) return;
    panX = e.touches[0].clientX - dragStartX;
    panY = e.touches[0].clientY - dragStartY;
    applyTransform();
  });

  photoStage.addEventListener('touchend', (e) => {
    isDragging = false;
    if (zoomScale <= 1 && e.changedTouches.length === 1) {
      const diff = e.changedTouches[0].clientX - touchStartX;
      if (Math.abs(diff) > 54) {
        stepPhoto(diff < 0 ? 1 : -1);
      }
    }
  });

  viewerFavBtn.onclick = async () => {
    const item = photoList[photoIndex];
    if (!item) return;
    try {
      const updated = await toggleFavorite(item.id, !item.is_favorite, item.family_id);
      item.is_favorite = updated.is_favorite;
      updatePhotoFavButton(item);
      showToast(item.is_favorite ? 'Added to Favorites' : 'Removed from Favorites', 'success');
      if (onDataChanged) await onDataChanged();
    } catch (err) {
      showToast(err.message || 'Failed to update favorite.', 'error');
    }
  };

  viewerDownloadBtn.onclick = async () => {
    const item = photoList[photoIndex];
    if (!item) return;
    try {
      await downloadMediaItem(item);
      showToast(`Downloading ${item.file_name}`, 'success');
    } catch (err) {
      showToast(err.message || 'Download failed.', 'error');
    }
  };

  viewerDeleteBtn.onclick = async () => {
    const item = photoList[photoIndex];
    if (!item) return;
    const confirmed = await confirmDialog({
      title: 'Move Photo to Recently Deleted?',
      message: `"${item.file_name}" will be moved to Recently Deleted. You can restore or permanently delete it later.`,
      confirmLabel: 'Move to Trash',
      danger: true,
    });
    if (!confirmed) return;

    try {
      await softDeleteMedia(item);
      showToast('Moved to Recently Deleted', 'success');
      photoList.splice(photoIndex, 1);
      if (photoList.length === 0) {
        closePhotoViewer();
      } else {
        photoIndex = Math.min(photoIndex, photoList.length - 1);
        renderCurrentPhoto();
      }
      if (onDataChanged) await onDataChanged();
    } catch (err) {
      showToast(err.message || 'Delete failed.', 'error');
    }
  };

  // Video Player
  async function openVideo(item) {
    if (!item) return;
    activeVideoItem = item;
    videoTitle.textContent = item.file_name;
    videoMeta.textContent = `${formatBytes(item.size_bytes)} • ${formatDateTime(item.created_at)}`;
    videoViewer.classList.remove('hidden');
    document.body.style.overflow = 'hidden';

    videoPlayerEl.pause();
    videoPlayerEl.removeAttribute('src');
    videoPlayerEl.load();

    try {
      const signedUrl = await getMediaPlaybackUrl(item);
      if (!signedUrl) throw new Error('Could not generate video playback URL.');
      videoPlayerEl.src = signedUrl;
      videoPlayerEl.play().catch(() => {});
    } catch (err) {
      showToast(err.message || 'Could not play video.', 'error');
    }
  }

  function closeVideoViewer() {
    videoPlayerEl.pause();
    videoPlayerEl.removeAttribute('src');
    videoPlayerEl.load();
    activeVideoItem = null;
    videoViewer.classList.add('hidden');
    document.body.style.overflow = '';
  }

  videoPlayPauseBtn.onclick = () => {
    if (videoPlayerEl.paused) {
      videoPlayerEl.play().catch(() => {});
    } else {
      videoPlayerEl.pause();
    }
  };

  videoFullscreenBtn.onclick = () => {
    if (videoPlayerEl.requestFullscreen) {
      videoPlayerEl.requestFullscreen().catch(() => {});
    } else if (videoPlayerEl.webkitEnterFullscreen) {
      videoPlayerEl.webkitEnterFullscreen();
    }
  };

  videoDownloadBtn.onclick = async () => {
    if (!activeVideoItem) return;
    try {
      await downloadMediaItem(activeVideoItem);
      showToast(`Downloading ${activeVideoItem.file_name}`, 'success');
    } catch (err) {
      showToast(err.message || 'Download failed.', 'error');
    }
  };

  videoDeleteBtn.onclick = async () => {
    if (!activeVideoItem) return;
    const item = activeVideoItem;
    const confirmed = await confirmDialog({
      title: 'Move Video to Recently Deleted?',
      message: `"${item.file_name}" will be moved to Recently Deleted.`,
      confirmLabel: 'Move to Trash',
      danger: true,
    });
    if (!confirmed) return;

    try {
      await softDeleteMedia(item);
      closeVideoViewer();
      showToast('Video moved to Recently Deleted', 'success');
      if (onDataChanged) await onDataChanged();
    } catch (err) {
      showToast(err.message || 'Delete failed.', 'error');
    }
  };

  closeVideoViewerBtn.onclick = closeVideoViewer;

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (!photoViewer.classList.contains('hidden')) {
      if (e.key === 'Escape') closePhotoViewer();
      if (e.key === 'ArrowRight') stepPhoto(1);
      if (e.key === 'ArrowLeft') stepPhoto(-1);
      if (e.key === '+' || e.key === '=') setZoom(zoomScale + 0.35);
      if (e.key === '-') setZoom(zoomScale - 0.35);
    } else if (!videoViewer.classList.contains('hidden')) {
      if (e.key === 'Escape') closeVideoViewer();
      if (e.key === ' ' && document.activeElement !== videoPlayerEl) {
        e.preventDefault();
        videoPlayPauseBtn.click();
      }
      if (e.key.toLowerCase() === 'f') videoFullscreenBtn.click();
    }
  });

  return {
    openPhoto,
    openVideo,
    closePhotoViewer,
    closeVideoViewer,
  };
}
