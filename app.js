import {
  assignMediaToAlbum,
  changePassword,
  createAlbum,
  createFamilyWorkspace,
  deleteAlbum,
  downloadMediaItem,
  emptyTrash,
  fetchActiveFamilyContext,
  fetchActivityLogs,
  fetchAlbums,
  fetchAllMedia,
  fetchFamilyMembers,
  fetchProfile,
  inviteFamilyMember,
  joinFamilyByCode,
  permanentlyDeleteMedia,
  removeFamilyMember,
  renameAlbum,
  renameFamilyWorkspace,
  restoreMedia,
  softDeleteMedia,
  toggleFavorite,
  updateFamilyMemberRole,
  updateProfile,
} from './api.js';
import {
  clearSavedSupabaseConfig,
  getSupabaseConfig,
  isSupabaseConfigured,
  saveSupabaseConfig,
} from './config.js';
import { clearSignedUrlCache, getSupabaseClient, resetSupabaseClient } from './supabaseClient.js';
import { createUploadManager } from './ui/upload.js';
import { createViewers } from './ui/viewer.js';
import {
  confirmDialog,
  escapeHtml,
  formatBytes,
  formatDate,
  formatDateTime,
  formatDuration,
  getInitials,
  openModal,
  showToast,
} from './utils.js';

const state = {
  user: null,
  profile: null,
  family: null,
  membership: null,
  familyMembers: [],
  media: [],
  albums: [],
  activities: [],
  activeView: 'dashboard',
  selectedAlbumId: null, // used when viewing an album inside Albums view
  searchQuery: '',
  sortOrder: 'newest',
  filterAlbumId: 'all',
  authMode: 'signin',
  pendingInviteCode: new URLSearchParams(window.location.search).get('invite') || '',
  loading: false,
};

// DOM References
const authView = document.getElementById('authView');
const familySetupView = document.getElementById('familySetupView');
const appShell = document.getElementById('appShell');
const authBanner = document.getElementById('authBanner');
const familySetupBanner = document.getElementById('familySetupBanner');
const authTabs = document.getElementById('authTabs');
const signinForm = document.getElementById('signinForm');
const signupForm = document.getElementById('signupForm');
const forgotForm = document.getElementById('forgotForm');
const recoveryForm = document.getElementById('recoveryForm');
const createFamilyForm = document.getElementById('createFamilyForm');
const joinFamilyForm = document.getElementById('joinFamilyForm');

const sidebar = document.getElementById('sidebar');
const sidebarBackdrop = document.getElementById('sidebarBackdrop');
const pageTitle = document.getElementById('pageTitle');
const viewContainer = document.getElementById('viewContainer');

const globalMediaInput = document.getElementById('globalMediaInput');
const photoOnlyInput = document.getElementById('photoOnlyInput');
const videoOnlyInput = document.getElementById('videoOnlyInput');

let viewers;
let uploadManager;

// ---------------- Helpers ----------------
function getActiveMedia() {
  return state.media.filter((m) => !m.deleted_at);
}

function getTrashMedia() {
  return state.media.filter((m) => Boolean(m.deleted_at));
}

function getStorageMetrics() {
  const { defaultQuotaBytes } = getSupabaseConfig();
  const quotaBytes = Number(state.family?.storage_quota_bytes) || defaultQuotaBytes;
  const active = getActiveMedia();
  const trash = getTrashMedia();

  const photoBytes = active
    .filter((m) => m.media_type === 'photo')
    .reduce((sum, m) => sum + (Number(m.size_bytes) || 0), 0);
  const videoBytes = active
    .filter((m) => m.media_type === 'video')
    .reduce((sum, m) => sum + (Number(m.size_bytes) || 0), 0);
  const trashBytes = trash.reduce((sum, m) => sum + (Number(m.size_bytes) || 0), 0);
  const usedBytes = photoBytes + videoBytes + trashBytes;
  const availableBytes = Math.max(0, quotaBytes - usedBytes);
  const pct = quotaBytes > 0 ? Math.min(100, Math.round((usedBytes / quotaBytes) * 100)) : 0;

  return { quotaBytes, photoBytes, videoBytes, trashBytes, usedBytes, availableBytes, pct };
}

function setAuthBanner(message, type = 'error') {
  if (!message) {
    authBanner.classList.add('hidden');
    authBanner.textContent = '';
    return;
  }
  authBanner.className = `status-banner ${type}`;
  authBanner.textContent = message;
}

function setAuthMode(mode) {
  state.authMode = mode;
  setAuthBanner('');

  document.querySelectorAll('.auth-tab[data-auth-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.authMode === mode);
  });

  signinForm.classList.toggle('hidden', mode !== 'signin');
  signupForm.classList.toggle('hidden', mode !== 'signup');
  forgotForm.classList.toggle('hidden', mode !== 'forgot');
  recoveryForm.classList.toggle('hidden', mode !== 'recovery');
  authTabs.classList.toggle('hidden', mode === 'forgot' || mode === 'recovery');
}

function refreshConfigBanner() {
  // Subtle connection link remains available without cluttering the login screen.
}

function openSupabaseConfigModal() {
  const current = getSupabaseConfig();
  openModal(
    `
    <div class="modal-header">
      <h3>Supabase Cloud Connection</h3>
    </div>
    <p style="font-size: 0.84rem; color: var(--text-secondary); margin-bottom: 16px; line-height: 1.5;">
      Enter your Supabase Project URL and public <strong>anon / publishable</strong> key. Never paste a secret <code>service_role</code> key here.
    </p>
    <form id="supabaseConfigForm">
      <div class="form-group">
        <label class="form-label" for="cfgUrl">Supabase Project URL</label>
        <input class="form-input" id="cfgUrl" type="url" placeholder="https://your-project-ref.supabase.co" value="${escapeHtml(current.url)}" required />
      </div>
      <div class="form-group">
        <label class="form-label" for="cfgAnon">Supabase Anon / Publishable Key</label>
        <textarea class="form-textarea" id="cfgAnon" rows="3" placeholder="eyJhbGciOi..." required>${escapeHtml(current.anonKey)}</textarea>
      </div>
      <div class="modal-actions" style="justify-content: space-between;">
        <button type="button" id="cfgClearBtn" class="btn btn-ghost btn-sm">Clear Saved</button>
        <div style="display: flex; gap: 10px;">
          <button type="button" id="cfgCancelBtn" class="btn btn-secondary">Cancel</button>
          <button type="submit" class="btn btn-primary">Save Connection</button>
        </div>
      </div>
    </form>
    `,
    (card, close) => {
      card.querySelector('#cfgCancelBtn').onclick = close;
      card.querySelector('#cfgClearBtn').onclick = () => {
        clearSavedSupabaseConfig();
        resetSupabaseClient();
        refreshConfigBanner();
        close();
        showToast('Cleared saved Supabase connection.', 'info');
      };
      card.querySelector('#supabaseConfigForm').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const url = card.querySelector('#cfgUrl').value;
          const anon = card.querySelector('#cfgAnon').value;
          saveSupabaseConfig(url, anon);
          resetSupabaseClient();
          refreshConfigBanner();
          close();
          showToast('Supabase connection saved!', 'success');
          await initAuthAndSession();
        } catch (err) {
          showToast(err.message, 'error', 4800);
        }
      };
    }
  );
}

function isAdmin() {
  return state.membership?.role === 'admin';
}

function getUploaderLabel(userId) {
  if (!userId) return 'Family';
  if (userId === state.user?.id) return 'You';
  const found = state.familyMembers.find((m) => m.user_id === userId);
  return found?.profile?.full_name || found?.invited_email?.split('@')[0] || 'Family Member';
}

function setFamilySetupBanner(message, type = 'error') {
  if (!message) {
    familySetupBanner.classList.add('hidden');
    familySetupBanner.textContent = '';
    return;
  }
  familySetupBanner.className = `status-banner ${type}`;
  familySetupBanner.textContent = message;
}

function setFamilySetupTab(tab) {
  setFamilySetupBanner('');
  document.querySelectorAll('[data-family-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.familyTab === tab);
  });
  createFamilyForm.classList.toggle('hidden', tab !== 'create');
  joinFamilyForm.classList.toggle('hidden', tab !== 'join');
}

// ---------------- Data Sync ----------------
async function syncVaultData() {
  if (!state.user) return;
  state.loading = true;
  try {
    const [profile, ctx] = await Promise.all([
      fetchProfile(),
      fetchActiveFamilyContext(),
    ]);
    state.profile = profile;
    state.family = ctx.family;
    state.membership = ctx.membership;

    if (!state.family) {
      showFamilyOnboarding();
      return;
    }

    const [familyMembers, media, albums, activities] = await Promise.all([
      fetchFamilyMembers(state.family.id),
      fetchAllMedia(state.family.id),
      fetchAlbums(state.family.id),
      fetchActivityLogs(state.family.id, 25),
    ]);
    state.familyMembers = familyMembers;
    state.media = media;
    state.albums = albums;
    state.activities = activities;
    updateShellMeta();
    renderCurrentView();
  } catch (err) {
    showToast(err.message || 'Failed to sync vault data.', 'error');
  } finally {
    state.loading = false;
  }
}

function updateShellMeta() {
  const active = getActiveMedia();
  const photos = active.filter((m) => m.media_type === 'photo');
  const videos = active.filter((m) => m.media_type === 'video');
  const favs = active.filter((m) => m.is_favorite);
  const trash = getTrashMedia();

  document.getElementById('navPhotoCount').textContent = photos.length;
  document.getElementById('navVideoCount').textContent = videos.length;
  document.getElementById('navAlbumCount').textContent = state.albums.length;
  document.getElementById('navFavCount').textContent = favs.length;
  document.getElementById('navTrashCount').textContent = trash.length;

  const { usedBytes, quotaBytes, pct } = getStorageMetrics();
  document.getElementById('sidebarStoragePct').textContent = `${pct}%`;
  document.getElementById('sidebarStorageFill').style.width = `${pct}%`;
  document.getElementById('sidebarStorageText').textContent = `${formatBytes(usedBytes)} of ${formatBytes(quotaBytes)} used`;

  const displayName = state.profile?.full_name || state.user?.user_metadata?.full_name || 'Family Member';
  const email = state.user?.email || '—';
  const roleLabel = isAdmin() ? 'Admin' : 'Member';
  const famName = state.family?.name || 'Family Cloud';
  document.getElementById('sidebarFamilySubtitle').textContent = `${famName} • ${roleLabel}`;
  document.getElementById('sidebarUserName').textContent = displayName;
  document.getElementById('sidebarUserEmail').textContent = email;
  document.getElementById('sidebarAvatar').textContent = getInitials(displayName, email);
}

// ---------------- Navigation ----------------
function navigateTo(viewName) {
  state.activeView = viewName;
  if (viewName !== 'albums') {
    state.selectedAlbumId = null;
  }
  state.searchQuery = '';
  state.filterAlbumId = 'all';

  document.querySelectorAll('#sidebarNav .nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });
  document.querySelectorAll('.mobile-bottom-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });

  sidebar.classList.remove('open');
  sidebarBackdrop.classList.remove('open');

  const titles = {
    dashboard: 'Dashboard',
    photos: 'All Photos',
    videos: 'All Videos',
    albums: 'Albums & Folders',
    favorites: 'Favorites',
    trash: 'Recently Deleted',
    settings: 'Vault Settings',
  };
  pageTitle.textContent = titles[viewName] || 'MY VAULT';
  renderCurrentView();
}

// ---------------- Media Filtering & Cards ----------------
function filterAndSortItems(items) {
  const q = state.searchQuery.trim().toLowerCase();
  let filtered = items.filter((item) => {
    if (q && !(item.file_name || '').toLowerCase().includes(q)) return false;
    if (state.filterAlbumId !== 'all') {
      if (state.filterAlbumId === 'unassigned') {
        if (item.album_id) return false;
      } else if (item.album_id !== state.filterAlbumId) {
        return false;
      }
    }
    return true;
  });

  filtered.sort((a, b) => {
    const tA = new Date(a.created_at).getTime();
    const tB = new Date(b.created_at).getTime();
    return state.sortOrder === 'oldest' ? tA - tB : tB - tA;
  });

  return filtered;
}

function renderMediaCards(items, { isTrash = false } = {}) {
  if (!items.length) {
    return `
      <div class="empty-state animate-in">
        <div class="empty-state-icon">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>
        </div>
        <h3>${isTrash ? 'Recently Deleted is Empty' : 'No Media Found'}</h3>
        <p>${
          isTrash
            ? 'Deleted photos and videos appear here so you can restore or permanently erase them.'
            : 'Upload photos or videos to store them safely in your private cloud vault.'
        }</p>
      </div>
    `;
  }

  return `
    <div class="media-grid animate-in">
      ${items
        .map((item) => {
          const isVideo = item.media_type === 'video';
          const thumbMarkup = item.thumbUrl
            ? `<img src="${escapeHtml(item.thumbUrl)}" alt="${escapeHtml(item.file_name)}" loading="lazy" />`
            : `<div class="video-placeholder">
                 <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
                   ${isVideo ? '<rect x="2" y="5" width="15" height="14" rx="2"/><path d="M17 9l5-3v12l-5-3z"/>' : '<rect x="3" y="3" width="18" height="18" rx="2"/>'}
                 </svg>
               </div>`;

          const videoOverlays = isVideo
            ? `
              <div class="media-play-badge">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><polygon points="7 4 20 12 7 20 7 4"/></svg>
              </div>
              ${item.duration_seconds ? `<span class="video-badge">${formatDuration(item.duration_seconds)}</span>` : `<span class="video-badge">VIDEO</span>`}
            `
            : '';

          const quickFav = !isTrash
            ? `
              <div class="media-quick-top">
                <button type="button" class="pill-icon-btn ${item.is_favorite ? 'fav-active' : ''}" data-action="fav" data-id="${item.id}" title="Toggle Favorite">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="${item.is_favorite ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
                </button>
              </div>
            `
            : '';

          const canPurge = isAdmin() || item.uploaded_by === state.user?.id;
          const actionsRow = isTrash
            ? `
              <div class="media-actions-row">
                <button type="button" class="btn btn-secondary btn-sm" style="flex:1;" data-action="restore" data-id="${item.id}">Restore</button>
                ${canPurge ? `<button type="button" class="btn btn-danger btn-sm" data-action="purge" data-id="${item.id}" title="Delete Forever">Purge</button>` : ''}
              </div>
            `
            : `
              <div class="media-actions-row">
                <button type="button" class="btn btn-ghost btn-sm" data-action="album" data-id="${item.id}" title="Move to Album/Folder">Album</button>
                <button type="button" class="btn btn-ghost btn-sm" data-action="download" data-id="${item.id}" title="Download">Save</button>
                <button type="button" class="btn btn-ghost btn-sm" style="color: #FF8C8C;" data-action="delete" data-id="${item.id}" title="Delete">Delete</button>
              </div>
            `;

          return `
            <article class="media-card" data-media-id="${item.id}">
              <div class="media-thumb-wrap" data-action="open" data-id="${item.id}">
                ${thumbMarkup}
                ${videoOverlays}
                ${quickFav}
              </div>
              <div class="media-card-body">
                <div class="media-title" title="${escapeHtml(item.file_name)}">${escapeHtml(item.file_name)}</div>
                <div class="media-meta">
                  <span>${formatBytes(item.size_bytes)} • ${escapeHtml(getUploaderLabel(item.uploaded_by))}</span>
                  <span>${formatDate(item.created_at)}</span>
                </div>
                ${actionsRow}
              </div>
            </article>
          `;
        })
        .join('')}
    </div>
  `;
}

function bindMediaGridEvents(displayedItems) {
  const byId = new Map(state.media.map((m) => [m.id, m]));

  viewContainer.querySelectorAll('[data-action]').forEach((el) => {
    el.onclick = async (e) => {
      e.stopPropagation();
      const action = el.dataset.action;
      const id = el.dataset.id;
      const item = byId.get(id);
      if (!item) return;

      if (action === 'open') {
        if (item.deleted_at) return;
        if (item.media_type === 'video') {
          viewers.openVideo(item);
        } else {
          const photoGroup = displayedItems.filter((x) => x.media_type === 'photo');
          const idx = photoGroup.findIndex((x) => x.id === item.id);
          viewers.openPhoto(photoGroup, Math.max(0, idx));
        }
      } else if (action === 'fav') {
        try {
          const updated = await toggleFavorite(item.id, !item.is_favorite, item.family_id);
          item.is_favorite = updated.is_favorite;
          updateShellMeta();
          renderCurrentView();
        } catch (err) {
          showToast(err.message, 'error');
        }
      } else if (action === 'download') {
        try {
          await downloadMediaItem(item);
          showToast(`Downloading ${item.file_name}`, 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      } else if (action === 'album') {
        openMoveToAlbumModal(item);
      } else if (action === 'delete') {
        const ok = await confirmDialog({
          title: 'Delete File?',
          message: `Move "${item.file_name}" to Recently Deleted?`,
          confirmLabel: 'Move to Trash',
          danger: true,
        });
        if (!ok) return;
        try {
          await softDeleteMedia(item);
          showToast('Moved to Recently Deleted', 'success');
          await syncVaultData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      } else if (action === 'restore') {
        try {
          await restoreMedia(item);
          showToast(`Restored ${item.file_name}`, 'success');
          await syncVaultData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      } else if (action === 'purge') {
        const ok = await confirmDialog({
          title: 'Permanently Delete?',
          message: `This will permanently delete "${item.file_name}" from cloud storage and cannot be undone.`,
          confirmLabel: 'Delete Forever',
          danger: true,
        });
        if (!ok) return;
        try {
          await permanentlyDeleteMedia(item);
          showToast('Permanently deleted from cloud storage.', 'success');
          await syncVaultData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    };
  });
}

// ---------------- Modals ----------------
function openCreateAlbumModal() {
  openModal(
    `
    <div class="modal-header">
      <h3>Create Album / Folder</h3>
    </div>
    <form id="createAlbumForm">
      <div class="form-group">
        <label class="form-label" for="newAlbumName">Album Name</label>
        <input class="form-input" id="newAlbumName" type="text" placeholder="e.g. Switzerland Trip 2026" required />
      </div>
      <div class="form-group">
        <label class="form-label" for="newAlbumDesc">Description (optional)</label>
        <textarea class="form-textarea" id="newAlbumDesc" rows="2" placeholder="Private memories…"></textarea>
      </div>
      <div class="modal-actions">
        <button type="button" id="cancelAlbumBtn" class="btn btn-secondary">Cancel</button>
        <button type="submit" class="btn btn-primary">Create Album</button>
      </div>
    </form>
    `,
    (card, close) => {
      card.querySelector('#cancelAlbumBtn').onclick = close;
      card.querySelector('#createAlbumForm').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const name = card.querySelector('#newAlbumName').value;
          const description = card.querySelector('#newAlbumDesc').value;
          await createAlbum({ familyId: state.family.id, name, description });
          close();
          showToast(`Album "${name.trim()}" created.`, 'success');
          await syncVaultData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    }
  );
}

function openMoveToAlbumModal(item) {
  const options = state.albums
    .map(
      (alb) =>
        `<option value="${alb.id}" ${item.album_id === alb.id ? 'selected' : ''}>${escapeHtml(alb.name)}</option>`
    )
    .join('');

  openModal(
    `
    <div class="modal-header">
      <h3>Organize Into Album / Folder</h3>
    </div>
    <p style="font-size: 0.85rem; color: var(--text-secondary); margin-bottom: 14px;">
      Choose an album for <strong>${escapeHtml(item.file_name)}</strong>:
    </p>
    <form id="moveAlbumForm">
      <div class="form-group">
        <label class="form-label" for="moveAlbumSelect">Destination Album</label>
        <select class="form-select" id="moveAlbumSelect">
          <option value="">— No Album (Unassigned) —</option>
          ${options}
        </select>
      </div>
      <div class="modal-actions">
        <button type="button" id="moveCancelBtn" class="btn btn-secondary">Cancel</button>
        <button type="submit" class="btn btn-primary">Save</button>
      </div>
    </form>
    `,
    (card, close) => {
      card.querySelector('#moveCancelBtn').onclick = close;
      card.querySelector('#moveAlbumForm').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const val = card.querySelector('#moveAlbumSelect').value || null;
          await assignMediaToAlbum(item.id, val, state.family.id);
          close();
          showToast('Album assignment updated.', 'success');
          await syncVaultData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    }
  );
}

// ---------------- View Renderers ----------------
function renderDashboard() {
  const active = getActiveMedia();
  const photos = active.filter((m) => m.media_type === 'photo');
  const videos = active.filter((m) => m.media_type === 'video');
  const { usedBytes, availableBytes, quotaBytes, pct } = getStorageMetrics();
  const recent = active.slice(0, 6);

  viewContainer.innerHTML = `
    <div class="kpi-grid animate-in">
      <div class="kpi-card">
        <div class="kpi-head">
          <span class="kpi-label">Total Photos</span>
          <div class="kpi-icon">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>
          </div>
        </div>
        <div class="kpi-value">${photos.length}</div>
        <div class="kpi-sub">High-resolution private photos</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-head">
          <span class="kpi-label">Total Videos</span>
          <div class="kpi-icon">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><rect x="2" y="5" width="15" height="14" rx="2"/><path d="M17 9l5-3v12l-5-3z"/></svg>
          </div>
        </div>
        <div class="kpi-value">${videos.length}</div>
        <div class="kpi-sub">Streamable personal clips</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-head">
          <span class="kpi-label">Total Storage Used</span>
          <div class="kpi-icon">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>
          </div>
        </div>
        <div class="kpi-value">${formatBytes(usedBytes)}</div>
        <div class="kpi-sub">${pct}% of ${formatBytes(quotaBytes)} vault quota</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-head">
          <span class="kpi-label">Available Storage</span>
          <div class="kpi-icon">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
          </div>
        </div>
        <div class="kpi-value">${formatBytes(availableBytes)}</div>
        <div class="kpi-sub">Encrypted private cloud space</div>
      </div>
    </div>

    <div class="dashboard-split animate-in">
      <section class="section-card">
        <div class="section-head">
          <h2 class="section-title">Recently Uploaded</h2>
          <button type="button" id="dashViewAllBtn" class="btn btn-secondary btn-sm">Browse Gallery</button>
        </div>
        ${
          recent.length
            ? `<div class="recent-grid">
                ${recent
                  .map(
                    (item) => `
                  <div class="recent-tile" data-recent-id="${item.id}" title="${escapeHtml(item.file_name)}">
                    ${
                      item.thumbUrl
                        ? `<img src="${escapeHtml(item.thumbUrl)}" alt="${escapeHtml(item.file_name)}" loading="lazy" />`
                        : `<div class="video-placeholder"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2" y="5" width="15" height="14" rx="2"/><path d="M17 9l5-3v12l-5-3z"/></svg></div>`
                    }
                    ${item.media_type === 'video' ? `<div class="media-play-badge" style="width:36px;height:36px;"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><polygon points="7 4 20 12 7 20 7 4"/></svg></div>` : ''}
                    <div class="recent-tile-overlay">${escapeHtml(item.file_name)}</div>
                  </div>
                `
                  )
                  .join('')}
              </div>`
            : `<div class="empty-state" style="padding: 36px 16px;">
                 <h3>Your Vault is Ready</h3>
                 <p>Upload your first photos or videos to see them appear here across all your devices.</p>
                 <button type="button" id="dashEmptyUploadBtn" class="btn btn-primary btn-sm">Upload First Media</button>
               </div>`
        }
      </section>

      <section class="section-card">
        <div class="section-head">
          <h2 class="section-title">Recent Activity</h2>
          <span style="font-size: 0.76rem; color: var(--text-muted);">Live Audit Log</span>
        </div>
        ${
          state.activities.length
            ? `<div class="activity-list">
                ${state.activities
                  .map(
                    (act) => `
                  <div class="activity-item">
                    <div class="activity-dot">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
                    </div>
                    <div style="min-width:0; flex:1;">
                      <div class="activity-text">
                        <strong>${escapeHtml(act.action.toUpperCase())}</strong> — ${escapeHtml(act.item_name || act.details)}
                      </div>
                      <div class="activity-time">${escapeHtml(act.details || '')} • ${formatDateTime(act.created_at)}</div>
                    </div>
                  </div>
                `
                  )
                  .join('')}
              </div>`
            : `<p style="font-size: 0.86rem; color: var(--text-secondary);">No recorded vault activity yet.</p>`
        }
      </section>
    </div>
  `;

  const dashViewAllBtn = document.getElementById('dashViewAllBtn');
  if (dashViewAllBtn) dashViewAllBtn.onclick = () => navigateTo('photos');

  const dashEmptyUploadBtn = document.getElementById('dashEmptyUploadBtn');
  if (dashEmptyUploadBtn) dashEmptyUploadBtn.onclick = () => globalMediaInput.click();

  viewContainer.querySelectorAll('[data-recent-id]').forEach((tile) => {
    tile.onclick = () => {
      const id = tile.dataset.recentId;
      const item = active.find((m) => m.id === id);
      if (!item) return;
      if (item.media_type === 'video') {
        viewers.openVideo(item);
      } else {
        viewers.openPhoto(photos, Math.max(0, photos.findIndex((p) => p.id === item.id)));
      }
    };
  });
}

function renderGalleryView(mode) {
  const active = getActiveMedia();
  let baseItems = active;
  let forcedUploadType = null;
  let headingLabel = 'Media';

  if (mode === 'photos') {
    baseItems = active.filter((m) => m.media_type === 'photo');
    forcedUploadType = 'photo';
    headingLabel = 'photos';
  } else if (mode === 'videos') {
    baseItems = active.filter((m) => m.media_type === 'video');
    forcedUploadType = 'video';
    headingLabel = 'videos';
  } else if (mode === 'favorites') {
    baseItems = active.filter((m) => m.is_favorite);
    headingLabel = 'favorite items';
  }

  const displayed = filterAndSortItems(baseItems);

  const albumOptions = state.albums
    .map(
      (alb) =>
        `<option value="${alb.id}" ${state.filterAlbumId === alb.id ? 'selected' : ''}>${escapeHtml(alb.name)}</option>`
    )
    .join('');

  const dropzoneHtml =
    mode === 'photos' || mode === 'videos'
      ? `
      <div id="galleryDropzone" class="dropzone animate-in">
        <div class="dropzone-icon">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
        </div>
        <h3>Drop ${mode === 'photos' ? 'Photos' : 'Videos'} Here or Click to Upload</h3>
        <p>${mode === 'photos' ? 'Multi-photo upload with full-resolution private cloud storage' : 'Resumable large-file video upload with automatic thumbnail capture'}</p>
      </div>
    `
      : '';

  viewContainer.innerHTML = `
    <div class="gallery-toolbar animate-in">
      <div class="toolbar-group">
        <div class="search-box">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input id="gallerySearchInput" class="form-input" type="search" placeholder="Search ${headingLabel} by name…" value="${escapeHtml(state.searchQuery)}" />
        </div>
        <select id="galleryAlbumFilter" class="form-select" style="width: auto; min-width: 165px;">
          <option value="all" ${state.filterAlbumId === 'all' ? 'selected' : ''}>All Albums / Folders</option>
          <option value="unassigned" ${state.filterAlbumId === 'unassigned' ? 'selected' : ''}>Unassigned</option>
          ${albumOptions}
        </select>
        <select id="gallerySortSelect" class="form-select" style="width: auto; min-width: 165px;">
          <option value="newest" ${state.sortOrder === 'newest' ? 'selected' : ''}>Sort: Newest First</option>
          <option value="oldest" ${state.sortOrder === 'oldest' ? 'selected' : ''}>Sort: Oldest First</option>
        </select>
      </div>
      <div style="display:flex; gap: 10px;">
        <button type="button" id="toolbarNewAlbumBtn" class="btn btn-secondary btn-sm">+ New Album</button>
        ${
          mode === 'photos' || mode === 'videos'
            ? `<button type="button" id="toolbarUploadBtn" class="btn btn-primary btn-sm">Upload ${mode === 'photos' ? 'Photos' : 'Videos'}</button>`
            : ''
        }
      </div>
    </div>

    ${dropzoneHtml}

    <div id="galleryCountHint" style="font-size: 0.8rem; color: var(--text-secondary); margin-bottom: 14px;">
      Showing ${displayed.length} of ${baseItems.length} ${headingLabel}
    </div>

    ${renderMediaCards(displayed)}
  `;

  document.getElementById('gallerySearchInput').oninput = (e) => {
    state.searchQuery = e.target.value;
    const nextFiltered = filterAndSortItems(baseItems);
    const gridParent = viewContainer.querySelector('.media-grid, .empty-state');
    if (gridParent) {
      gridParent.outerHTML = renderMediaCards(nextFiltered);
      document.getElementById('galleryCountHint').textContent = `Showing ${nextFiltered.length} of ${baseItems.length} ${headingLabel}`;
      bindMediaGridEvents(nextFiltered);
    }
  };

  document.getElementById('galleryAlbumFilter').onchange = (e) => {
    state.filterAlbumId = e.target.value;
    renderCurrentView();
  };

  document.getElementById('gallerySortSelect').onchange = (e) => {
    state.sortOrder = e.target.value;
    renderCurrentView();
  };

  document.getElementById('toolbarNewAlbumBtn').onclick = openCreateAlbumModal;

  const toolbarUploadBtn = document.getElementById('toolbarUploadBtn');
  if (toolbarUploadBtn) {
    toolbarUploadBtn.onclick = () => {
      if (forcedUploadType === 'photo') photoOnlyInput.click();
      else if (forcedUploadType === 'video') videoOnlyInput.click();
      else globalMediaInput.click();
    };
  }

  const dropzone = document.getElementById('galleryDropzone');
  if (dropzone) {
    dropzone.onclick = () => {
      if (forcedUploadType === 'photo') photoOnlyInput.click();
      else if (forcedUploadType === 'video') videoOnlyInput.click();
    };
    dropzone.ondragover = (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    };
    dropzone.ondragleave = () => dropzone.classList.remove('dragover');
    dropzone.ondrop = (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      if (e.dataTransfer?.files?.length) {
        uploadManager.processFiles(e.dataTransfer.files, forcedUploadType);
      }
    };
  }

  bindMediaGridEvents(displayed);
}

function renderAlbumsView() {
  const active = getActiveMedia();

  if (state.selectedAlbumId) {
    const album = state.albums.find((a) => a.id === state.selectedAlbumId);
    if (!album) {
      state.selectedAlbumId = null;
      return renderAlbumsView();
    }

    const albumItems = filterAndSortItems(active.filter((m) => m.album_id === album.id));
    pageTitle.textContent = `Album: ${album.name}`;

    viewContainer.innerHTML = `
      <div class="gallery-toolbar animate-in">
        <div class="toolbar-group">
          <button type="button" id="backToAlbumsBtn" class="btn btn-secondary btn-sm">← All Albums</button>
          <div class="search-box">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            <input id="albumDetailSearch" class="form-input" type="search" placeholder="Search inside album…" value="${escapeHtml(state.searchQuery)}" />
          </div>
        </div>
        <div style="display:flex; gap: 10px;">
          <button type="button" id="renameAlbumBtn" class="btn btn-secondary btn-sm">Rename</button>
          <button type="button" id="uploadIntoAlbumBtn" class="btn btn-primary btn-sm">Upload Here</button>
        </div>
      </div>
      ${renderMediaCards(albumItems)}
    `;

    document.getElementById('backToAlbumsBtn').onclick = () => {
      state.selectedAlbumId = null;
      pageTitle.textContent = 'Albums & Folders';
      renderCurrentView();
    };
    document.getElementById('albumDetailSearch').oninput = (e) => {
      state.searchQuery = e.target.value;
      renderCurrentView();
    };
    document.getElementById('uploadIntoAlbumBtn').onclick = () => globalMediaInput.click();
    document.getElementById('renameAlbumBtn').onclick = () => {
      openModal(
        `
        <div class="modal-header"><h3>Rename Album</h3></div>
        <form id="renameAlbumForm">
          <div class="form-group">
            <label class="form-label" for="renameAlbumInput">Album Name</label>
            <input class="form-input" id="renameAlbumInput" type="text" value="${escapeHtml(album.name)}" required />
          </div>
          <div class="modal-actions">
            <button type="button" id="cancelRenameBtn" class="btn btn-secondary">Cancel</button>
            <button type="submit" class="btn btn-primary">Save Name</button>
          </div>
        </form>
        `,
        (card, close) => {
          card.querySelector('#cancelRenameBtn').onclick = close;
          card.querySelector('#renameAlbumForm').onsubmit = async (e) => {
            e.preventDefault();
            try {
              await renameAlbum(album.id, card.querySelector('#renameAlbumInput').value, state.family.id);
              close();
              showToast('Album renamed.', 'success');
              await syncVaultData();
            } catch (err) {
              showToast(err.message, 'error');
            }
          };
        }
      );
    };

    bindMediaGridEvents(albumItems);
    return;
  }

  viewContainer.innerHTML = `
    <div class="gallery-toolbar animate-in">
      <div>
        <h2 style="font-size: 1.02rem; font-weight: 600;">Personal Albums & Folders</h2>
        <p style="font-size: 0.78rem; color: var(--text-secondary);">Organize both photos and videos into private folders</p>
      </div>
      <button type="button" id="createAlbumTopBtn" class="btn btn-primary btn-sm">+ Create Album</button>
    </div>

    ${
      state.albums.length
        ? `<div class="albums-grid animate-in">
            ${state.albums
              .map((album) => {
                const itemsInAlbum = active.filter((m) => m.album_id === album.id);
                const coverItem = itemsInAlbum.find((m) => Boolean(m.thumbUrl));
                return `
                  <article class="album-card" data-open-album="${album.id}">
                    <div class="album-cover">
                      ${
                        coverItem
                          ? `<img src="${escapeHtml(coverItem.thumbUrl)}" alt="${escapeHtml(album.name)}" loading="lazy" />`
                          : `<svg width="38" height="38" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" stroke-width="1.5"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`
                      }
                    </div>
                    <div class="album-body">
                      <div style="min-width:0;">
                        <div class="album-name">${escapeHtml(album.name)}</div>
                        <div class="album-count">${itemsInAlbum.length} item(s)</div>
                      </div>
                      <button type="button" class="btn btn-ghost btn-sm" style="color: #FF8C8C;" data-delete-album="${album.id}" title="Delete Album">Delete</button>
                    </div>
                  </article>
                `;
              })
              .join('')}
          </div>`
        : `<div class="empty-state animate-in">
             <div class="empty-state-icon">
               <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
             </div>
             <h3>No Albums Created Yet</h3>
             <p>Group special trips, family events, and personal videos into dedicated albums.</p>
             <button type="button" id="emptyCreateAlbumBtn" class="btn btn-primary btn-sm">Create First Album</button>
           </div>`
    }
  `;

  document.getElementById('createAlbumTopBtn').onclick = openCreateAlbumModal;
  const emptyBtn = document.getElementById('emptyCreateAlbumBtn');
  if (emptyBtn) emptyBtn.onclick = openCreateAlbumModal;

  viewContainer.querySelectorAll('[data-open-album]').forEach((card) => {
    card.onclick = () => {
      state.selectedAlbumId = card.dataset.openAlbum;
      state.searchQuery = '';
      renderCurrentView();
    };
  });

  viewContainer.querySelectorAll('[data-delete-album]').forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const id = btn.dataset.deleteAlbum;
      const alb = state.albums.find((a) => a.id === id);
      const ok = await confirmDialog({
        title: 'Delete Album?',
        message: `Delete folder "${alb?.name || ''}"? Media inside will stay safe in All Photos / All Videos.`,
        confirmLabel: 'Delete Album',
        danger: true,
      });
      if (!ok) return;
      try {
        await deleteAlbum(id, state.family.id);
        showToast('Album removed.', 'success');
        await syncVaultData();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });
}

function renderTrashView() {
  const trash = getTrashMedia();
  viewContainer.innerHTML = `
    <div class="gallery-toolbar animate-in">
      <div>
        <h2 style="font-size: 1.02rem; font-weight: 600;">Recently Deleted (${trash.length})</h2>
        <p style="font-size: 0.78rem; color: var(--text-secondary);">Restore items or permanently purge them from Supabase Storage</p>
      </div>
      ${
        trash.length
          ? `<button type="button" id="emptyTrashBtn" class="btn btn-danger btn-sm">Empty Trash Forever</button>`
          : ''
      }
    </div>
    ${renderMediaCards(trash, { isTrash: true })}
  `;

  const emptyBtn = document.getElementById('emptyTrashBtn');
  if (emptyBtn) {
    emptyBtn.onclick = async () => {
      const ok = await confirmDialog({
        title: 'Empty Recently Deleted?',
        message: `Permanently erase all ${trash.length} item(s) from cloud storage? This cannot be undone.`,
        confirmLabel: 'Empty Trash',
        danger: true,
      });
      if (!ok) return;
      try {
        await emptyTrash(trash, state.family.id);
        showToast('Trash emptied permanently.', 'success');
        await syncVaultData();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  }

  bindMediaGridEvents(trash);
}

function renderSettingsView() {
  const { quotaBytes, photoBytes, videoBytes, trashBytes, usedBytes, availableBytes, pct } = getStorageMetrics();
  const cfg = getSupabaseConfig();
  const displayName = state.profile?.full_name || state.user?.user_metadata?.full_name || '';
  const adminUser = isAdmin();
  const familyName = state.family?.name || 'Family Workspace';

  const memberRowsHtml = state.familyMembers
    .map((m) => {
      const mName = m.profile?.full_name || m.invited_email?.split('@')[0] || 'Invited Member';
      const mEmail = m.profile?.email || m.invited_email || '—';
      const isSelf = m.user_id && m.user_id === state.user?.id;
      const roleBadge =
        m.role === 'admin'
          ? '<span class="security-badge" style="background: var(--gold-dim); color: var(--gold-light); border-color: var(--gold-border);">ADMIN</span>'
          : '<span class="security-badge">MEMBER</span>';
      const statusBadge =
        m.status === 'pending'
          ? '<span style="font-size:0.72rem; color: var(--warning); margin-left:6px;">Pending Invite</span>'
          : '';
      const inviteCopyBtn =
        adminUser && m.status === 'pending' && m.invite_code
          ? `<button type="button" class="btn btn-secondary btn-sm" data-copy-invite="${escapeHtml(m.invite_code)}">Copy Invite</button>`
          : '';
      const adminActions =
        adminUser && !isSelf
          ? `
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
              ${inviteCopyBtn}
              <button type="button" class="btn btn-ghost btn-sm" data-toggle-role="${m.id}" data-next-role="${m.role === 'admin' ? 'member' : 'admin'}">
                ${m.role === 'admin' ? 'Make Member' : 'Make Admin'}
              </button>
              <button type="button" class="btn btn-danger btn-sm" data-remove-member="${m.id}" data-member-label="${escapeHtml(mEmail)}">
                ${m.status === 'pending' ? 'Revoke' : 'Remove'}
              </button>
            </div>
          `
          : inviteCopyBtn;

      return `
        <div class="setting-row" style="gap: 12px; flex-wrap: wrap;">
          <div style="min-width: 180px;">
            <div style="font-weight: 600;">${escapeHtml(mName)} ${isSelf ? '<span style="color:var(--gold); font-size:0.75rem;">(You)</span>' : ''}${statusBadge}</div>
            <div style="font-size: 0.76rem; color: var(--text-muted);">${escapeHtml(mEmail)}</div>
          </div>
          <div style="display:flex; align-items:center; gap: 8px; flex-wrap: wrap;">
            ${roleBadge}
            ${adminActions}
          </div>
        </div>
      `;
    })
    .join('');

  viewContainer.innerHTML = `
    <div class="settings-grid animate-in">
      <section class="section-card" style="grid-column: 1 / -1;">
        <div class="section-head">
          <div>
            <h2 class="section-title">Family Workspace & Members</h2>
            <p style="font-size: 0.78rem; color: var(--text-secondary); margin-top: 2px;">
              Shared family cloud workspace • Your role: <strong class="gold-text">${adminUser ? 'Admin' : 'Member'}</strong>
            </p>
          </div>
          <span class="security-badge">${state.familyMembers.length} Account(s)</span>
        </div>

        ${
          adminUser
            ? `
          <form id="familyRenameForm" style="display:flex; gap:10px; flex-wrap:wrap; align-items:flex-end; margin-bottom: 18px; padding-bottom: 18px; border-bottom: 1px solid var(--border-subtle);">
            <div class="form-group" style="flex:1; min-width:220px; margin-bottom:0;">
              <label class="form-label" for="familyNameInput">Family Workspace Name</label>
              <input class="form-input" id="familyNameInput" type="text" value="${escapeHtml(familyName)}" required />
            </div>
            <button type="submit" class="btn btn-secondary">Rename Family</button>
          </form>

          <form id="inviteMemberForm" style="display:flex; gap:10px; flex-wrap:wrap; align-items:flex-end; margin-bottom: 18px; padding-bottom: 18px; border-bottom: 1px solid var(--border-subtle);">
            <div class="form-group" style="flex:2; min-width:220px; margin-bottom:0;">
              <label class="form-label" for="inviteEmailInput">Invite Family Member by Email</label>
              <input class="form-input" id="inviteEmailInput" type="email" placeholder="family.member@example.com" required />
            </div>
            <div class="form-group" style="flex:1; min-width:130px; margin-bottom:0;">
              <label class="form-label" for="inviteRoleSelect">Role</label>
              <select class="form-select" id="inviteRoleSelect">
                <option value="member">Member</option>
                <option value="admin">Admin</option>
              </select>
            </div>
            <button type="submit" class="btn btn-primary">+ Invite Member</button>
          </form>
        `
            : `
          <div class="setting-row" style="margin-bottom: 10px;">
            <span>Family Workspace</span>
            <strong>${escapeHtml(familyName)}</strong>
          </div>
        `
        }

        <div id="familyRosterList">
          ${memberRowsHtml || '<p style="color:var(--text-secondary); font-size:0.86rem;">No members found.</p>'}
        </div>
      </section>

      <section class="section-card">
        <div class="section-head">
          <h2 class="section-title">Profile Settings</h2>
        </div>
        <form id="profileSettingsForm">
          <div class="form-group">
            <label class="form-label" for="settingsFullName">Display Name</label>
            <input class="form-input" id="settingsFullName" type="text" value="${escapeHtml(displayName)}" required />
          </div>
          <div class="form-group">
            <label class="form-label" for="settingsEmail">Account Email</label>
            <input class="form-input" id="settingsEmail" type="email" value="${escapeHtml(state.user?.email || '')}" disabled />
          </div>
          <button type="submit" class="btn btn-primary">Save Profile</button>
        </form>
      </section>

      <section class="section-card">
        <div class="section-head">
          <h2 class="section-title">Change Password</h2>
        </div>
        <form id="changePasswordForm">
          <div class="form-group">
            <label class="form-label" for="newPassInput">New Password (min 8 chars)</label>
            <input class="form-input" id="newPassInput" type="password" minlength="8" autocomplete="new-password" required />
          </div>
          <div class="form-group">
            <label class="form-label" for="confirmPassInput">Confirm New Password</label>
            <input class="form-input" id="confirmPassInput" type="password" minlength="8" autocomplete="new-password" required />
          </div>
          <button type="submit" class="btn btn-primary">Update Vault Password</button>
        </form>
      </section>

      <section class="section-card">
        <div class="section-head">
          <h2 class="section-title">Family Storage Information</h2>
          <span class="gold-text" style="font-weight: 700;">${pct}% Used</span>
        </div>
        <div class="storage-bar-track" style="height: 10px; margin-bottom: 16px;">
          <div class="storage-bar-fill" style="width: ${pct}%;"></div>
        </div>
        <div class="setting-row"><span>Family Vault Quota</span><strong>${formatBytes(quotaBytes)}</strong></div>
        <div class="setting-row"><span>Total Used</span><strong>${formatBytes(usedBytes)}</strong></div>
        <div class="setting-row"><span>Photos Storage</span><span>${formatBytes(photoBytes)}</span></div>
        <div class="setting-row"><span>Videos Storage</span><span>${formatBytes(videoBytes)}</span></div>
        <div class="setting-row"><span>Recently Deleted</span><span>${formatBytes(trashBytes)}</span></div>
        <div class="setting-row"><span>Available Space</span><strong class="gold-text">${formatBytes(availableBytes)}</strong></div>
      </section>

      <section class="section-card">
        <div class="section-head">
          <h2 class="section-title">Account Security</h2>
          <span class="security-badge">RLS + Private Bucket</span>
        </div>
        <div class="setting-row"><span>Workspace Access</span><span>${adminUser ? 'Family Admin' : 'Family Member'}</span></div>
        <div class="setting-row"><span>Last Sign-In</span><span>${formatDateTime(state.user?.last_sign_in_at)}</span></div>
        <div class="setting-row"><span>Storage Bucket</span><span>${escapeHtml(cfg.bucket)} (Private)</span></div>
        <div class="setting-row"><span>Signed URLs</span><span>Time-limited (1 hr)</span></div>
        <div style="display:flex; flex-wrap:wrap; gap:10px; margin-top: 18px;">
          <button type="button" id="settingsSupabaseCfgBtn" class="btn btn-secondary">Supabase Connection</button>
          <button type="button" id="settingsLogoutBtn" class="btn btn-danger">Secure Logout</button>
        </div>
      </section>
    </div>
  `;

  const familyRenameForm = document.getElementById('familyRenameForm');
  if (familyRenameForm) {
    familyRenameForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const updatedFam = await renameFamilyWorkspace(
          state.family.id,
          document.getElementById('familyNameInput').value
        );
        state.family = updatedFam;
        updateShellMeta();
        showToast('Family workspace renamed.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  }

  const inviteMemberForm = document.getElementById('inviteMemberForm');
  if (inviteMemberForm) {
    inviteMemberForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const email = document.getElementById('inviteEmailInput').value;
        const role = document.getElementById('inviteRoleSelect').value;
        const invite = await inviteFamilyMember({
          familyId: state.family.id,
          email,
          role,
        });
        inviteMemberForm.reset();
        const inviteUrl = `${window.location.origin}${window.location.pathname}?invite=${invite.invite_code}`;
        openModal(
          `
          <div class="modal-header"><h3>Family Invitation Created</h3></div>
          <p style="font-size: 0.86rem; color: var(--text-secondary); line-height: 1.5; margin-bottom: 14px;">
            <strong>${escapeHtml(invite.invited_email)}</strong> has been added as <strong>${escapeHtml(invite.role)}</strong>. When they create an account or sign in with this email, they will join automatically—or share this invite link/code:
          </p>
          <div class="form-group">
            <label class="form-label">Invite Code</label>
            <input class="form-input" readonly value="${escapeHtml(invite.invite_code)}" onclick="this.select()" />
          </div>
          <div class="form-group">
            <label class="form-label">Direct Invite Link</label>
            <input class="form-input" readonly value="${escapeHtml(inviteUrl)}" onclick="this.select()" />
          </div>
          <div class="modal-actions">
            <button type="button" id="copyInviteLinkBtn" class="btn btn-secondary">Copy Link</button>
            <button type="button" id="doneInviteBtn" class="btn btn-primary">Done</button>
          </div>
          `,
          (card, close) => {
            card.querySelector('#copyInviteLinkBtn').onclick = async () => {
              try {
                await navigator.clipboard.writeText(inviteUrl);
                showToast('Invite link copied!', 'success');
              } catch {
                showToast('Select and copy the link manually.', 'info');
              }
            };
            card.querySelector('#doneInviteBtn').onclick = close;
          }
        );
        await syncVaultData();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  }

  viewContainer.querySelectorAll('[data-copy-invite]').forEach((btn) => {
    btn.onclick = async () => {
      const code = btn.dataset.copyInvite;
      const inviteUrl = `${window.location.origin}${window.location.pathname}?invite=${code}`;
      try {
        await navigator.clipboard.writeText(inviteUrl);
        showToast(`Copied invite link (code: ${code})`, 'success');
      } catch {
        showToast(`Invite code: ${code}`, 'info', 5000);
      }
    };
  });

  viewContainer.querySelectorAll('[data-toggle-role]').forEach((btn) => {
    btn.onclick = async () => {
      const memberId = btn.dataset.toggleRole;
      const nextRole = btn.dataset.nextRole;
      try {
        await updateFamilyMemberRole(memberId, nextRole, state.family.id);
        showToast(`Member role updated to ${nextRole}.`, 'success');
        await syncVaultData();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });

  viewContainer.querySelectorAll('[data-remove-member]').forEach((btn) => {
    btn.onclick = async () => {
      const memberId = btn.dataset.removeMember;
      const label = btn.dataset.memberLabel;
      const ok = await confirmDialog({
        title: 'Remove Family Member?',
        message: `Revoke access for "${label}" from ${familyName}?`,
        confirmLabel: 'Remove Access',
        danger: true,
      });
      if (!ok) return;
      try {
        await removeFamilyMember(memberId, state.family.id, label);
        showToast('Member access revoked.', 'success');
        await syncVaultData();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });

  document.getElementById('profileSettingsForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const updated = await updateProfile(
        { full_name: document.getElementById('settingsFullName').value },
        state.family?.id
      );
      state.profile = updated;
      updateShellMeta();
      showToast('Profile saved.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  document.getElementById('changePasswordForm').onsubmit = async (e) => {
    e.preventDefault();
    const p1 = document.getElementById('newPassInput').value;
    const p2 = document.getElementById('confirmPassInput').value;
    if (p1 !== p2) {
      showToast('Passwords do not match.', 'error');
      return;
    }
    try {
      await changePassword(p1, state.family?.id);
      document.getElementById('changePasswordForm').reset();
      showToast('Vault password updated successfully.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  document.getElementById('settingsSupabaseCfgBtn').onclick = openSupabaseConfigModal;
  document.getElementById('settingsLogoutBtn').onclick = handleLogout;
}

function renderCurrentView() {
  switch (state.activeView) {
    case 'dashboard':
      return renderDashboard();
    case 'photos':
      return renderGalleryView('photos');
    case 'videos':
      return renderGalleryView('videos');
    case 'albums':
      return renderAlbumsView();
    case 'favorites':
      return renderGalleryView('favorites');
    case 'trash':
      return renderTrashView();
    case 'settings':
      return renderSettingsView();
    default:
      return renderDashboard();
  }
}

// ---------------- Auth Lifecycle ----------------
async function handleLogout() {
  try {
    const client = getSupabaseClient();
    if (client) await client.auth.signOut();
  } catch {
    // ignore
  }
  clearSignedUrlCache();
  state.user = null;
  state.profile = null;
  state.family = null;
  state.membership = null;
  state.familyMembers = [];
  state.media = [];
  state.albums = [];
  state.activities = [];
  appShell.classList.add('hidden');
  familySetupView.classList.add('hidden');
  authView.classList.remove('hidden');
  setAuthMode('signin');
  showToast('Signed out securely.', 'info');
}

function showFamilyOnboarding() {
  authView.classList.add('hidden');
  appShell.classList.add('hidden');
  familySetupView.classList.remove('hidden');
  document.getElementById('familySetupEmailLabel').textContent = state.user?.email || '';
  if (state.pendingInviteCode) {
    document.getElementById('inviteCodeInput').value = state.pendingInviteCode;
    setFamilySetupTab('join');
  } else {
    setFamilySetupTab('create');
  }
}

async function enterAuthenticatedApp(user) {
  state.user = user;
  authView.classList.add('hidden');

  try {
    // If the user opened an invite link (?invite=...), attempt automatic join
    if (state.pendingInviteCode) {
      try {
        await joinFamilyByCode(state.pendingInviteCode);
        state.pendingInviteCode = '';
        window.history.replaceState({}, document.title, window.location.pathname);
        showToast('Joined family workspace!', 'success');
      } catch (inviteErr) {
        console.warn('Auto invite claim notice:', inviteErr?.message);
      }
    }

    const [profile, ctx] = await Promise.all([
      fetchProfile(),
      fetchActiveFamilyContext(),
    ]);
    state.profile = profile;
    state.family = ctx.family;
    state.membership = ctx.membership;

    if (!state.family) {
      showFamilyOnboarding();
      return;
    }

    familySetupView.classList.add('hidden');
    appShell.classList.remove('hidden');
    updateShellMeta();
    navigateTo(state.activeView || 'dashboard');
    await syncVaultData();
  } catch (err) {
    showToast(err.message || 'Unable to load family workspace.', 'error');
  }
}

let authSubBound = false;

async function initAuthAndSession() {
  refreshConfigBanner();
  const client = getSupabaseClient();
  if (!client) {
    appShell.classList.add('hidden');
    authView.classList.remove('hidden');
    return;
  }

  if (!authSubBound) {
    authSubBound = true;
    client.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        appShell.classList.add('hidden');
        familySetupView.classList.add('hidden');
        authView.classList.remove('hidden');
        setAuthMode('recovery');
        setAuthBanner('Enter your new password below.', 'info');
      } else if (event === 'SIGNED_OUT') {
        state.user = null;
        state.family = null;
        state.membership = null;
        clearSignedUrlCache();
        appShell.classList.add('hidden');
        familySetupView.classList.add('hidden');
        authView.classList.remove('hidden');
      } else if (event === 'SIGNED_IN' && session?.user && state.authMode !== 'recovery') {
        if (!state.user || state.user.id !== session.user.id) {
          enterAuthenticatedApp(session.user);
        }
      }
    });
  }

  try {
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    if (data?.session?.user) {
      await enterAuthenticatedApp(data.session.user);
    } else {
      appShell.classList.add('hidden');
      authView.classList.remove('hidden');
    }
  } catch (err) {
    setAuthBanner(err.message || 'Unable to verify session.', 'error');
  }
}

// ---------------- Event Bindings ----------------
function bindEvents() {
  document.querySelectorAll('.auth-tab[data-auth-mode]').forEach((tab) => {
    tab.onclick = () => setAuthMode(tab.dataset.authMode);
  });

  document.querySelectorAll('[data-family-tab]').forEach((tab) => {
    tab.onclick = () => setFamilySetupTab(tab.dataset.familyTab);
  });

  document.getElementById('familySetupLogoutBtn').onclick = handleLogout;

  createFamilyForm.onsubmit = async (e) => {
    e.preventDefault();
    const btn = document.getElementById('createFamilySubmitBtn');
    btn.disabled = true;
    setFamilySetupBanner('');
    try {
      const name = document.getElementById('newFamilyNameInput').value;
      await createFamilyWorkspace(name);
      showToast('Family workspace created! You are Admin.', 'success');
      await enterAuthenticatedApp(state.user);
    } catch (err) {
      setFamilySetupBanner(err.message || 'Could not create family workspace.', 'error');
    } finally {
      btn.disabled = false;
    }
  };

  joinFamilyForm.onsubmit = async (e) => {
    e.preventDefault();
    const btn = document.getElementById('joinFamilySubmitBtn');
    btn.disabled = true;
    setFamilySetupBanner('');
    try {
      const code = document.getElementById('inviteCodeInput').value;
      await joinFamilyByCode(code);
      showToast('Joined family workspace!', 'success');
      await enterAuthenticatedApp(state.user);
    } catch (err) {
      setFamilySetupBanner(err.message || 'Could not join family workspace.', 'error');
    } finally {
      btn.disabled = false;
    }
  };

  document.getElementById('showForgotBtn').onclick = () => setAuthMode('forgot');
  document.getElementById('backToSigninBtn').onclick = () => setAuthMode('signin');
  document.getElementById('openConfigLinkBtn').onclick = openSupabaseConfigModal;

  signinForm.onsubmit = async (e) => {
    e.preventDefault();
    const client = getSupabaseClient();
    if (!client) {
      openSupabaseConfigModal();
      return;
    }
    const btn = document.getElementById('signinSubmitBtn');
    btn.disabled = true;
    setAuthBanner('');
    try {
      const email = document.getElementById('signinEmail').value.trim();
      const password = document.getElementById('signinPassword').value;
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (error) throw error;
      if (data?.user) {
        await enterAuthenticatedApp(data.user);
      }
    } catch (err) {
      setAuthBanner(err.message || 'Sign in failed.', 'error');
    } finally {
      btn.disabled = false;
    }
  };

  signupForm.onsubmit = async (e) => {
    e.preventDefault();
    const client = getSupabaseClient();
    if (!client) {
      openSupabaseConfigModal();
      return;
    }
    const btn = document.getElementById('signupSubmitBtn');
    btn.disabled = true;
    setAuthBanner('');
    try {
      const fullName = document.getElementById('signupName').value.trim();
      const email = document.getElementById('signupEmail').value.trim();
      const password = document.getElementById('signupPassword').value;
      const { data, error } = await client.auth.signUp({
        email,
        password,
        options: {
          data: { full_name: fullName },
          emailRedirectTo: window.location.origin + window.location.pathname,
        },
      });
      if (error) throw error;
      if (data?.session?.user) {
        await enterAuthenticatedApp(data.session.user);
        showToast('Welcome to MY VAULT!', 'success');
      } else {
        setAuthBanner('Account created! Please check your email to confirm your address before signing in.', 'success');
        setAuthMode('signin');
      }
    } catch (err) {
      setAuthBanner(err.message || 'Sign up failed.', 'error');
    } finally {
      btn.disabled = false;
    }
  };

  forgotForm.onsubmit = async (e) => {
    e.preventDefault();
    const client = getSupabaseClient();
    if (!client) {
      openSupabaseConfigModal();
      return;
    }
    const btn = document.getElementById('forgotSubmitBtn');
    btn.disabled = true;
    setAuthBanner('');
    try {
      const email = document.getElementById('forgotEmail').value.trim();
      const { error } = await client.auth.resetPasswordForEmail(email, {
        redirectTo: window.location.origin + window.location.pathname,
      });
      if (error) throw error;
      setAuthBanner('Password recovery link sent. Check your inbox.', 'success');
    } catch (err) {
      setAuthBanner(err.message || 'Could not send recovery email.', 'error');
    } finally {
      btn.disabled = false;
    }
  };

  recoveryForm.onsubmit = async (e) => {
    e.preventDefault();
    const p1 = document.getElementById('recoveryPassword').value;
    const p2 = document.getElementById('recoveryConfirmPassword').value;
    if (p1 !== p2) {
      setAuthBanner('Passwords do not match.', 'error');
      return;
    }
    try {
      await changePassword(p1);
      setAuthMode('signin');
      setAuthBanner('Password updated! You can now sign in with your new password.', 'success');
    } catch (err) {
      setAuthBanner(err.message || 'Password update failed.', 'error');
    }
  };

  // Sidebar & Mobile navigation
  document.querySelectorAll('#sidebarNav .nav-item, .mobile-bottom-btn').forEach((btn) => {
    btn.onclick = () => navigateTo(btn.dataset.view);
  });

  document.getElementById('mobileMenuBtn').onclick = () => {
    sidebar.classList.add('open');
    sidebarBackdrop.classList.add('open');
  };

  sidebarBackdrop.onclick = () => {
    sidebar.classList.remove('open');
    sidebarBackdrop.classList.remove('open');
  };

  document.getElementById('sidebarLogoutBtn').onclick = handleLogout;
  document.getElementById('refreshViewBtn').onclick = syncVaultData;
  document.getElementById('desktopUploadBtn').onclick = () => globalMediaInput.click();
  document.getElementById('mobileFabUploadBtn').onclick = () => globalMediaInput.click();

  globalMediaInput.onchange = (e) => {
    if (e.target.files?.length) {
      uploadManager.processFiles(e.target.files);
      e.target.value = '';
    }
  };
  photoOnlyInput.onchange = (e) => {
    if (e.target.files?.length) {
      uploadManager.processFiles(e.target.files, 'photo');
      e.target.value = '';
    }
  };
  videoOnlyInput.onchange = (e) => {
    if (e.target.files?.length) {
      uploadManager.processFiles(e.target.files, 'video');
      e.target.value = '';
    }
  };
}

// ---------------- Bootstrap ----------------
window.addEventListener('DOMContentLoaded', () => {
  viewers = createViewers({
    onDataChanged: syncVaultData,
  });

  uploadManager = createUploadManager({
    getQuotaInfo: () => getStorageMetrics(),
    getActiveAlbumId: () => (state.activeView === 'albums' ? state.selectedAlbumId : null),
    getFamilyId: () => state.family?.id || null,
    onUploadSuccess: syncVaultData,
  });

  bindEvents();
  initAuthAndSession();
});
