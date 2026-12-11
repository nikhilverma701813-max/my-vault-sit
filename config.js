// MY VAULT — Public Client Configuration
// IMPORTANT: Never place a Supabase `service_role` secret key in frontend code.
// Only the Project URL and public `anon` / publishable key belong in the browser;
// all access control is enforced by Supabase Auth + PostgreSQL & Storage Row Level Security (RLS).

export const DEFAULT_CONFIG = {
  SUPABASE_URL: '',
  SUPABASE_ANON_KEY: '',
  STORAGE_BUCKET: 'vault-media',
  DEFAULT_QUOTA_BYTES: 5 * 1024 * 1024 * 1024, // 5 GB
};

const URL_KEY = 'my_vault_supabase_url';
const ANON_KEY = 'my_vault_supabase_anon_key';

export function getSupabaseConfig() {
  const savedUrl = localStorage.getItem(URL_KEY) || '';
  const savedAnon = localStorage.getItem(ANON_KEY) || '';
  return {
    url: (DEFAULT_CONFIG.SUPABASE_URL || savedUrl).trim().replace(/\/+$/, ''),
    anonKey: (DEFAULT_CONFIG.SUPABASE_ANON_KEY || savedAnon).trim(),
    bucket: DEFAULT_CONFIG.STORAGE_BUCKET,
    defaultQuotaBytes: DEFAULT_CONFIG.DEFAULT_QUOTA_BYTES,
  };
}

export function isServiceRoleKey(key) {
  if (!key || !key.includes('.')) return false;
  try {
    const payload = JSON.parse(atob(key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return payload?.role === 'service_role';
  } catch {
    return false;
  }
}

export function saveSupabaseConfig(url, anonKey) {
  const cleanUrl = (url || '').trim().replace(/\/+$/, '');
  const cleanKey = (anonKey || '').trim();
  if (!cleanUrl.startsWith('https://')) {
    throw new Error('Supabase Project URL must start with https://');
  }
  if (!cleanKey) {
    throw new Error('Supabase Publishable / Anon Key is required.');
  }
  if (isServiceRoleKey(cleanKey)) {
    throw new Error('Refused: Never use a secret service_role key in the frontend. Use the public anon/publishable key.');
  }
  localStorage.setItem(URL_KEY, cleanUrl);
  localStorage.setItem(ANON_KEY, cleanKey);
}

export function clearSavedSupabaseConfig() {
  localStorage.removeItem(URL_KEY);
  localStorage.removeItem(ANON_KEY);
}

export function isSupabaseConfigured() {
  const { url, anonKey } = getSupabaseConfig();
  return Boolean(url && anonKey && !isServiceRoleKey(anonKey));
}
