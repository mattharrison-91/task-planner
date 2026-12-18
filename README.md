# Task planner

A personal task planner you install on your iPhone and your computer. It has All tasks, Today, Follow Up, a daily catch-up pick for friends and family, repeating house jobs, and the Navigators 5x5x5 New Testament reading plan. It works offline, and once you sign in it syncs between devices through your own free Supabase project.

## 1. Set up sync (one time, about 5 minutes)

1. Create a free account at [supabase.com](https://supabase.com) and make a **New project** (any name and region; save the database password somewhere).
2. Open **SQL Editor → New query**, paste everything in [`supabase/schema.sql`](supabase/schema.sql) and press **Run**. It is safe to run again after an update.
3. Optional, but simplest: **Authentication → Sign In / Providers → Email** and turn off **Confirm email**. You can then create your account straight from the app. If you leave it on, Supabase emails you a confirmation link first.
4. Open **Project Settings → API** (or the **Connect** button) and copy the **Project URL** and the **anon public** key into [`config.js`](config.js).

The anon key is designed to be public. Row-level security in the schema means each account can only read and change its own tasks.

## 2. Install the app

Open the app's address (for example `https://<your-github-name>.github.io/task-planner/`):

- **iPhone:** in **Safari**, tap Share → **Add to Home Screen**.
- **Mac:** in **Safari**, **File → Add to Dock**. In Chrome or Edge, use the install icon at the right of the address bar.

Open it, tap **Sign in to sync**, and use the same email and password on each device.

## 3. Bring your old tasks across

In the app: **Settings → Import**, then choose a backup `.json` file. **Export** saves a backup at any time.

## Updating

Edit the files and push. If you change any app file, bump `VERSION` in `sw.js` so installed copies pick up the new version (close and reopen the app once).

## Files

| File | What it is |
| --- | --- |
| `index.html`, `app.css`, `app.js` | The app |
| `config.js` | Your Supabase URL and anon key |
| `sw.js` | Offline support |
| `manifest.webmanifest`, `icons/` | Install name and icons |
| `supabase/schema.sql` | Database table and security rules |
| `vendor/` | Supabase client library and the Plus Jakarta Sans font, kept locally so the app works offline |

## Privacy and security

- Runs entirely inside your browser's sandbox: it cannot read files, photos, contacts or other apps on your phone or computer.
- The only device permission it can ask for is the microphone, and only when you tap the mic to dictate a task.
- No trackers, analytics or ads. The only places it connects to are this site and your own Supabase project. Bible references open Bible Gateway only when you tap them.
- All code, the Supabase library and the font are served from this repository, not from other sites. A Content-Security-Policy stops the page loading or running anything else.
- Each account can only read and change its own rows (row-level security in `supabase/schema.sql`).
