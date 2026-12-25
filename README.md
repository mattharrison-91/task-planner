# Task planner

A personal task planner you install on your iPhone and your computer. It has All tasks (with priorities E, 1, 2, 3), Today, a “Plan with Claude” chat, a daily catch-up pick for friends and family, repeating house jobs, a fortnightly spending-money tracker, and the Navigators 5x5x5 New Testament reading plan. It works offline, and once you sign in it syncs between devices through your own free Supabase project.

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

## 4. Optional: connect Claude for “Plan with Claude”

The **Plan with Claude** button (top of All tasks) lets you talk through what's on your plate and turns it into tasks. It needs an Anthropic API key, which is paid per use (a typical message costs well under 5 cents). Without it, the chat still splits what you type into separate tasks for you to tick and add.

1. Get an API key at [platform.claude.com](https://platform.claude.com) → **API keys** (add a little credit under **Billing**, and set a monthly spend limit if you like).
2. In Supabase: **Edge Functions → Secrets** → add a secret named `ANTHROPIC_API_KEY` with your key. Never put the key in `config.js` or anywhere in this repository.
3. **Edge Functions → Deploy a new function → Via editor**. Name it exactly `plan-tasks`, replace the sample code with everything in [`supabase/functions/plan-tasks/index.ts`](supabase/functions/plan-tasks/index.ts), and press **Deploy**. Leave **Verify JWT** on, so only people signed in to your planner can use it.

The key stays on Supabase's servers. When you send a message, the app passes your words and your open task titles to the function, which asks Claude and sends back suggestions. Nothing is added until you tick tasks and tap **Add**.

## Spending money

The **Money** tab shows how much spending money you have left. Your budget builds up by the hour: the hours (with decimals) since midnight Sydney time on the start date × your budget per hour, minus everything you've spent since the start date. Under **Budget settings** you enter the amount and how often you get it (day, week, fortnight, month or year) and the app works out the hourly rate, for example $170 a fortnight = $170 ÷ 336 hours. It refreshes every hour.

If you spend more than you have, the extra shows in small red text under the total as an over-spend. Until it's paid back, 1/3 of the money coming in pays it off and the other 2/3 is yours to spend. A refund pays off the over-spend first. You can also use spending money you have to pay off some or all of an over-spend straight away (the **Pay off** box under the total).

Each midnight (Sydney time), if you don't owe any over-spend, the spending list clears and whatever you have left carries over as your new starting amount, which keeps growing at your hourly rate. While you owe an over-spend the list stays until the midnight after it's paid off. To log a refund, enter a minus amount (like −20).

If you set up sync before the Money tab existed, run [`supabase/schema.sql`](supabase/schema.sql) once more in the SQL Editor so spending can sync.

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
| `supabase/functions/plan-tasks/` | The small server function that talks to Claude (optional) |
| `vendor/` | Supabase client library and the Plus Jakarta Sans font, kept locally so the app works offline |

## Privacy and security

- Runs entirely inside your browser's sandbox: it cannot read files, photos, contacts or other apps on your phone or computer.
- The only device permission it can ask for is the microphone, and only when you tap the mic to dictate a task.
- No trackers, analytics or ads. The only places it connects to are this site and your own Supabase project. If you set up Plan with Claude, your messages and open task titles go from your Supabase function to Anthropic's API only when you send a chat message. Bible references open Bible Gateway only when you tap them.
- All code, the Supabase library and the font are served from this repository, not from other sites. A Content-Security-Policy stops the page loading or running anything else.
- Each account can only read and change its own rows (row-level security in `supabase/schema.sql`).
