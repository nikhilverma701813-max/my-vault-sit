import { getSupabaseConfig } from './config.js';
import { getSignedUrl, getSignedUrls, getSupabaseClient } from './supabaseClient.js';

function requireClient() {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase is not configured yet.');
  return client;
}

export async function requireUser() {
  const client = requireClient();
  const { data, error } = await client.auth.getUser();
  if (error || !data?.user) {
    throw new Error('You must be signed in to access MY VAULT.');
  }
  return data.user;
}

export async function fetchProfile() {
  const client = requireClient();
  const user = await requireUser();

  const { data, error } = await client
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .maybeSingle();

  if (error) throw error;

  if (!data) {
    const fallbackProfile = {
      id: user.id,
      email: (user.email || '').toLowerCase(),
      full_name: user.user_metadata?.full_name || user.email?.split('@')[0] || 'Family Member',
    };
    const { data: inserted, error: insertErr } = await client
      .from('profiles')
      .upsert(fallbackProfile, { onConflict: 'id' })
      .select()
      .single();
    if (insertErr) throw insertErr;
    return inserted;
  }

  return data;
}

export async function updateProfile({ full_name }, familyId = null) {
  const client = requireClient();
  const user = await requireUser();

  const cleanName = (full_name || '').trim();
  if (!cleanName) throw new Error('Display name cannot be empty.');

  const { error: authErr } = await client.auth.updateUser({
    data: { full_name: cleanName },
  });
  if (authErr) throw authErr;

  const { data, error } = await client
    .from('profiles')
    .update({ full_name: cleanName })
    .eq('id', user.id)
    .select()
    .single();

  if (error) throw error;

  if (familyId) {
    await logActivity({
      familyId,
      action: 'security',
      item_name: cleanName,
      details: 'Updated profile display name',
    });
  }
  return data;
}

export async function changePassword(newPassword, familyId = null) {
  const client = requireClient();
  if (!newPassword || newPassword.length < 8) {
    throw new Error('Password must be at least 8 characters long.');
  }
  const { error } = await client.auth.updateUser({ password: newPassword });
  if (error) throw error;

  if (familyId) {
    await logActivity({
      familyId,
      action: 'security',
      item_name: 'Account Password',
      details: 'Changed vault password',
    });
  }
}

// ---------------- Family Workspace & Roles ----------------
export async function fetchActiveFamilyContext() {
  const client = requireClient();
  const user = await requireUser();

  // Claim any pending email invitations automatically on login
  await client.rpc('claim_pending_family_invites');

  const { data, error } = await client
    .from('family_members')
    .select('*, families(*)')
    .eq('user_id', user.id)
    .eq('status', 'active')
    .order('joined_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  if (!data || !data.families) {
    return { family: null, membership: null };
  }

  return {
    family: data.families,
    membership: {
      id: data.id,
      family_id: data.family_id,
      user_id: data.user_id,
      role: data.role,
      status: data.status,
      joined_at: data.joined_at,
    },
  };
}

export async function createFamilyWorkspace(familyName) {
  const client = requireClient();
  const cleanName = (familyName || '').trim();
  if (!cleanName) throw new Error('Family workspace name is required.');

  const { data, error } = await client.rpc('create_family_workspace', {
    p_family_name: cleanName,
  });
  if (error) throw error;

  await logActivity({
    familyId: data.id,
    action: 'family',
    item_name: cleanName,
    details: 'Created family workspace as Admin',
  });
  return data;
}

export async function joinFamilyByCode(inviteCode) {
  const client = requireClient();
  const cleanCode = (inviteCode || '').trim();
  if (!cleanCode) throw new Error('Invite code is required.');

  const { data, error } = await client.rpc('join_family_by_code', {
    p_invite_code: cleanCode,
  });
  if (error) throw error;

  await logActivity({
    familyId: data.family_id,
    action: 'family',
    item_name: data.invited_email || 'Member',
    details: 'Joined family workspace via invite',
  });
  return data;
}

export async function fetchFamilyMembers(familyId) {
  const client = requireClient();

  const { data: members, error } = await client
    .from('family_members')
    .select('*')
    .eq('family_id', familyId)
    .order('created_at', { ascending: true });

  if (error) throw error;

  const userIds = (members || []).map((m) => m.user_id).filter(Boolean);
  let profileMap = new Map();
  if (userIds.length > 0) {
    const { data: profiles } = await client
      .from('profiles')
      .select('id, email, full_name')
      .in('id', userIds);
    for (const p of profiles || []) {
      profileMap.set(p.id, p);
    }
  }

  return (members || []).map((m) => ({
    ...m,
    profile: m.user_id ? profileMap.get(m.user_id) || null : null,
  }));
}

export async function renameFamilyWorkspace(familyId, newName) {
  const client = requireClient();
  const cleanName = (newName || '').trim();
  if (!cleanName) throw new Error('Family name cannot be empty.');

  const { data, error } = await client
    .from('families')
    .update({ name: cleanName })
    .eq('id', familyId)
    .select()
    .single();

  if (error) throw error;
  await logActivity({
    familyId,
    action: 'family',
    item_name: cleanName,
    details: 'Renamed family workspace',
  });
  return data;
}

export async function inviteFamilyMember({ familyId, email, role = 'member' }) {
  const client = requireClient();
  const user = await requireUser();

  const cleanEmail = (email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('Please enter a valid family member email address.');
  }
  const safeRole = role === 'admin' ? 'admin' : 'member';

  const { data, error } = await client
    .from('family_members')
    .insert({
      family_id: familyId,
      invited_email: cleanEmail,
      role: safeRole,
      status: 'pending',
      invited_by: user.id,
    })
    .select()
    .single();

  if (error) {
    if (error.code === '23505') {
      throw new Error('This email has already been invited to your family workspace.');
    }
    throw error;
  }

  await logActivity({
    familyId,
    action: 'invite',
    item_name: cleanEmail,
    details: `Invited family member (${safeRole})`,
  });

  return data;
}

export async function updateFamilyMemberRole(memberId, role, familyId) {
  const client = requireClient();
  const safeRole = role === 'admin' ? 'admin' : 'member';

  const { data, error } = await client
    .from('family_members')
    .update({ role: safeRole })
    .eq('id', memberId)
    .eq('family_id', familyId)
    .select()
    .single();

  if (error) throw error;

  await logActivity({
    familyId,
    action: 'security',
    item_name: data.invited_email,
    details: `Changed member role to ${safeRole}`,
  });
  return data;
}

export async function removeFamilyMember(memberId, familyId, label = '') {
  const client = requireClient();

  const { error } = await client
    .from('family_members')
    .delete()
    .eq('id', memberId)
    .eq('family_id', familyId);

  if (error) throw error;

  await logActivity({
    familyId,
    action: 'family',
    item_name: label || 'Member',
    details: 'Removed member / revoked invite',
  });
}

// ---------------- Media (Table: public.media) ----------------
export async function fetchAllMedia(familyId) {
  const client = requireClient();

  const { data, error } = await client
    .from('media')
    .select('*')
    .eq('family_id', familyId)
    .order('created_at', { ascending: false });

  if (error) throw error;

  const items = data || [];
  const pathsToSign = [];
  for (const item of items) {
    if (item.thumbnail_path) {
      pathsToSign.push(item.thumbnail_path);
    } else if (item.media_type === 'photo' && item.storage_path) {
      pathsToSign.push(item.storage_path);
    }
  }

  const signedMap = await getSignedUrls(pathsToSign, 3600);

  return items.map((item) => ({
    ...item,
    thumbUrl: item.thumbnail_path
      ? signedMap[item.thumbnail_path] || null
      : item.media_type === 'photo'
        ? signedMap[item.storage_path] || null
        : null,
  }));
}

export async function getMediaPlaybackUrl(item) {
  if (!item?.storage_path) return null;
  return getSignedUrl(item.storage_path, 3600);
}

export async function insertMediaRecord(record) {
  const client = requireClient();
  const user = await requireUser();

  const payload = {
    family_id: record.family_id,
    uploaded_by: user.id,
    album_id: record.album_id || null,
    media_type: record.media_type,
    file_name: record.file_name,
    storage_path: record.storage_path,
    thumbnail_path: record.thumbnail_path || null,
    mime_type: record.mime_type || null,
    size_bytes: Number(record.size_bytes) || 0,
    width: record.width || null,
    height: record.height || null,
    duration_seconds: record.duration_seconds || null,
    is_favorite: false,
  };

  const { data, error } = await client
    .from('media')
    .insert(payload)
    .select()
    .single();

  if (error) throw error;

  await logActivity({
    familyId: record.family_id,
    action: 'upload',
    item_name: record.file_name,
    media_type: record.media_type,
    details: `Uploaded ${record.media_type} (${record.size_bytes} bytes)`,
  });

  return data;
}

export async function toggleFavorite(mediaId, nextFavorite, familyId) {
  const client = requireClient();

  const { data, error } = await client
    .from('media')
    .update({ is_favorite: Boolean(nextFavorite) })
    .eq('id', mediaId)
    .eq('family_id', familyId)
    .select()
    .single();

  if (error) throw error;
  return data;
}

export async function assignMediaToAlbum(mediaId, albumId, familyId) {
  const client = requireClient();

  const { data, error } = await client
    .from('media')
    .update({ album_id: albumId || null })
    .eq('id', mediaId)
    .eq('family_id', familyId)
    .select()
    .single();

  if (error) throw error;
  return data;
}

export async function softDeleteMedia(item) {
  const client = requireClient();

  const { error } = await client
    .from('media')
    .update({ deleted_at: new Date().toISOString() })
    .eq('id', item.id)
    .eq('family_id', item.family_id);

  if (error) throw error;

  await logActivity({
    familyId: item.family_id,
    action: 'delete',
    item_name: item.file_name,
    media_type: item.media_type,
    details: 'Moved to Recently Deleted',
  });
}

export async function restoreMedia(item) {
  const client = requireClient();

  const { error } = await client
    .from('media')
    .update({ deleted_at: null })
    .eq('id', item.id)
    .eq('family_id', item.family_id);

  if (error) throw error;

  await logActivity({
    familyId: item.family_id,
    action: 'restore',
    item_name: item.file_name,
    media_type: item.media_type,
    details: 'Restored from Recently Deleted',
  });
}

export async function permanentlyDeleteMedia(item) {
  const client = requireClient();
  const { bucket } = getSupabaseConfig();

  // Delete DB record first so RLS enforces admin or original uploader permission
  const { data: deletedRows, error } = await client
    .from('media')
    .delete()
    .eq('id', item.id)
    .eq('family_id', item.family_id)
    .select('id');

  if (error) throw error;
  if (!deletedRows || deletedRows.length === 0) {
    throw new Error('Only the uploader or a Family Admin can permanently delete this file.');
  }

  const pathsToRemove = [item.storage_path, item.thumbnail_path].filter(Boolean);
  if (pathsToRemove.length > 0) {
    const { error: storageErr } = await client.storage.from(bucket).remove(pathsToRemove);
    if (storageErr) throw storageErr;
  }

  await logActivity({
    familyId: item.family_id,
    action: 'purge',
    item_name: item.file_name,
    media_type: item.media_type,
    details: 'Permanently deleted from cloud storage',
  });
}

export async function emptyTrash(trashItems, familyId) {
  const client = requireClient();
  const { bucket } = getSupabaseConfig();

  if (!trashItems.length) return;

  const ids = trashItems.map((item) => item.id);
  const { data: deletedRows, error } = await client
    .from('media')
    .delete()
    .eq('family_id', familyId)
    .in('id', ids)
    .select('id, storage_path, thumbnail_path');

  if (error) throw error;

  const paths = [];
  for (const row of deletedRows || []) {
    if (row.storage_path) paths.push(row.storage_path);
    if (row.thumbnail_path) paths.push(row.thumbnail_path);
  }

  for (let i = 0; i < paths.length; i += 100) {
    const { error: storageErr } = await client.storage.from(bucket).remove(paths.slice(i, i + 100));
    if (storageErr) throw storageErr;
  }

  await logActivity({
    familyId,
    action: 'purge',
    item_name: `${(deletedRows || []).length} item(s)`,
    details: 'Emptied authorized items from Recently Deleted',
  });
}

export async function downloadMediaItem(item) {
  const signedUrl = await getSignedUrl(item.storage_path, 300, item.file_name);
  if (!signedUrl) throw new Error('Could not generate download URL.');

  const link = document.createElement('a');
  link.href = signedUrl;
  link.download = item.file_name || 'vault-file';
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();

  await logActivity({
    familyId: item.family_id,
    action: 'download',
    item_name: item.file_name,
    media_type: item.media_type,
    details: 'Downloaded original file',
  });
}

// ---------------- Albums ----------------
export async function fetchAlbums(familyId) {
  const client = requireClient();

  const { data, error } = await client
    .from('albums')
    .select('*')
    .eq('family_id', familyId)
    .order('created_at', { ascending: false });

  if (error) throw error;
  return data || [];
}

export async function createAlbum({ familyId, name, description = '' }) {
  const client = requireClient();
  const user = await requireUser();

  const cleanName = (name || '').trim();
  if (!cleanName) throw new Error('Album name is required.');

  const { data, error } = await client
    .from('albums')
    .insert({
      family_id: familyId,
      created_by: user.id,
      name: cleanName,
      description: (description || '').trim(),
    })
    .select()
    .single();

  if (error) throw error;

  await logActivity({
    familyId,
    action: 'album_create',
    item_name: cleanName,
    details: 'Created new family album',
  });

  return data;
}

export async function renameAlbum(albumId, newName, familyId) {
  const client = requireClient();

  const cleanName = (newName || '').trim();
  if (!cleanName) throw new Error('Album name cannot be empty.');

  const { data, error } = await client
    .from('albums')
    .update({ name: cleanName })
    .eq('id', albumId)
    .eq('family_id', familyId)
    .select()
    .single();

  if (error) throw error;
  return data;
}

export async function deleteAlbum(albumId, familyId) {
  const client = requireClient();

  const { error } = await client
    .from('albums')
    .delete()
    .eq('id', albumId)
    .eq('family_id', familyId);

  if (error) throw error;
}

// ---------------- Activity Logs ----------------
export async function logActivity({ familyId, action, item_name, media_type = null, details = '' }) {
  try {
    if (!familyId) return;
    const client = getSupabaseClient();
    if (!client) return;
    const { data } = await client.auth.getUser();
    if (!data?.user) return;

    await client.from('activity_logs').insert({
      family_id: familyId,
      user_id: data.user.id,
      action,
      item_name: item_name || '',
      media_type,
      details,
    });
  } catch (err) {
    console.warn('Activity log skipped:', err?.message);
  }
}

export async function fetchActivityLogs(familyId, limit = 25) {
  const client = requireClient();

  const { data, error } = await client
    .from('activity_logs')
    .select('*')
    .eq('family_id', familyId)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) throw error;
  return data || [];
}
