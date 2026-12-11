# MY VAULT — Family Private Cloud Storage

A luxury dark-emerald (`#043927` / `#0B1F19`) & gold (`#D4AF37`) family cloud storage web application built with **HTML, CSS, JavaScript**, and **Supabase** (PostgreSQL, Auth, Private Storage, and Row Level Security).

## Features Implemented
- **Family-Based Multi-User Workspace**:
  - One shared family workspace with multiple member accounts (`profiles`, `families`, `family_members`).
  - **Admin** and **Member** roles enforced by PostgreSQL RLS (`is_family_admin` / `is_family_member`).
  - Admins can invite family members by email, generate shareable invite links/codes, promote/demote roles, and remove/revoke access.
  - Invited users join automatically on sign-up/sign-in with the invited email or via invite code.
- **Private Cloud Storage & Security**:
  - Photos & videos stored in the private `vault-media` Supabase Storage bucket (`public = false`) under `<family_id>/media/...` and `<family_id>/thumbnails/...`.
  - Strict PostgreSQL & Storage RLS policies so only active members of the family workspace can access its files.
  - Time-limited Signed URLs for all previews, playback, and downloads.
  - Never exposes `service_role` keys in frontend code (guarded in `js/config.js`).
- **Full Gallery, Viewer & Quota Tracking**:
  - Dashboard KPIs (`Total Photos`, `Total Videos`, `Total Storage Used`, `Available Storage`), Recently Uploaded, and live Recent Activity.
  - Photo Lightbox (zoom in/out, pan, next/prev, keyboard & touch swipe, favorite, download, delete confirmation).
  - Video Player (resumable TUS uploads for files > 6 MB, client-side thumbnail capture, play/pause, fullscreen, download).
  - Shared Albums, Favorites, Recently Deleted (restore & permanent delete), and Family Workspace Settings.

## Supabase Backend Setup

1. Create a project at [supabase.com](https://supabase.com).
2. Open **SQL Editor** in your Supabase Dashboard, paste [supabase/schema.sql](supabase/schema.sql), and run it.
   - Creates `profiles`, `families`, `family_members`, `albums`, `media`, and `activity_logs`, enables **Row Level Security**, creates the private `vault-media` bucket (`public = false`), and configures family-scoped Storage RLS.
3. In **Authentication -> URL Configuration**, add your app URL (e.g. `http://localhost:8080`) to **Site URL** and **Redirect URLs**.
4. Find your public credentials in **Project Settings -> API** (or **Connect** button):
   - **Project URL** (`https://<project-ref>.supabase.co`)
   - **Publishable / `anon` key** (never share or embed your `service_role` secret key or database password)
5. Paste the Project URL and Anon Key into **Configure Supabase** in the app UI (or `DEFAULT_CONFIG` in `js/config.js`).

## Running Locally

```bash
python3 -m http.server 8080
```

Open `http://localhost:8080` on desktop or via your local network IP on mobile/tablet.
