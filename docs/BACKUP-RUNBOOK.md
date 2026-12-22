# Backing up Scope's cloud data

## Photos only (with Supabase Pro)

Supabase Pro copies the database every day by itself. It **never copies the photos**
(or the report PDFs, or the signed copies of reports), on any plan. This keeps your own
copy of them, up to date.

**What it does**

* Keeps one copy of every photo and PDF in
  `C:\Users\Tal\OneDrive\Scope-Photo-Backup\photos`, in the same folders as online.
* Keeps one copy of every **signed copy of a report** (the frozen PDF Scope keeps of
  each signed version, for ever) in `Scope-Photo-Backup\signed-copies`, the same way.
  Nothing else backs these up. Until a report has been signed online that folder is
  empty, and that is fine.
  Because that is inside OneDrive, the copy also goes up to your Microsoft cloud, so it
  survives this computer failing too, **but only while the OneDrive program is running
  and signed in** (the OneDrive cloud icon by the clock). If it is not running, the
  backup still works but warns you, and the copy stays on this computer only. (On a
  computer without OneDrive it goes in `Documents\Scope-Photo-Backup`.)
* Each run copies **only the new files**. A photo deleted in Scope stays in the copy.
  A file in the copy is never replaced or deleted.
* It only ever **downloads**. It cannot change, delete or upload anything online.
* No database password is needed.

**The two commands.** Open PowerShell and go to the Scope folder first:
`cd C:\Users\Tal\Desktop\CLaude`

1. The first backup, by hand. The first time takes about 5 minutes (a few seconds per
   file); after that, a few seconds a day:

   `powershell -ExecutionPolicy Bypass -File tools\backup-scope.ps1 -PhotosOnly`

2. Then switch on the daily copy (every day at 8 pm; if the computer is off it runs
   when it is next on, while you are logged in):

   `powershell -ExecutionPolicy Bypass -File tools\install-backup-schedule.ps1 -PhotosOnly`

   Add `-DryRun` to see what it would set up without doing it, or `-At 07:30` for a
   different time. To stop it: add `-Remove -PhotosOnly` instead. The weekly full
   backup task further down is a separate thing and is not affected.

**How to check it worked.** Open `OneDrive\Scope-Photo-Backup`:

* `LAST-PHOTO-BACKUP-OK.txt` says when the last good run was and how many files were
  copied, photos and signed copies. If its date is more than two days old, the daily
  copy is not running.
* `PHOTO-BACKUP-FAILED.txt` means the last run failed. It says what went wrong and what
  to do, in plain words. The usual cause is that the Supabase sign-in on this computer
  has run out: run `.tools\supabase.exe login` in the Scope folder, then run step 1
  again. A failed run never removes anything from the copy.
* To test the set-up without copying anything, add `-Check` to the step 1 command.
* Once, after the first backup: sign in at onedrive.live.com and check the
  `Scope-Photo-Backup` folder is there. That proves the copy reached the cloud.
* OneDrive keeps the folder the same everywhere: deleting it on this computer or on the
  website deletes it in both places (it sits in the OneDrive recycle bin for about 30
  days). So never delete it to "tidy up".

**Getting a photo back.** Find it in the `photos` folder (same folders as online). In
the Supabase dashboard open **Storage**, then the **inspection-media** bucket, go to the
same folder, and use **Upload file**. The backup script itself never uploads anything.
(If you have to make the folder first, the dashboard leaves a small empty marker file in
it; the backup knows to skip that.) A signed copy comes back the same way, from the
`signed-copies` folder into the **signed-copies** bucket. For bringing back a whole
bucket, see "Getting it back" further down.

**Keep it private.** This folder holds your clients' photos, including the inside of
their homes, and their signed reports. Do not share the folder or a OneDrive link to it.

---

Read the rest once. After the one-off setup, a full backup is one command and takes
about a minute.

## Why you need to do this yourself

Your data lives in two places: each phone, and the cloud (Supabase). **Neither is a
backup.** If the cloud is lost or damaged, or someone deletes the project, the phones
are all that is left, and phones get lost too.

I checked Supabase's own documentation on 8 October 2026 (when Scope was on the free
plan; on Supabase Pro the database is copied daily by Supabase, but the photos still
are not, which is what the section at the top is for):

* Your cloud is on the **free plan, which takes no automatic backups at all.** Supabase
  tell free-plan users to export their data regularly and keep copies somewhere else.
* **Photographs are never backed up, on any plan, even paid ones.** Their database
  backups do not include stored files, and every inspection photo is a stored file.
* If a project is deleted, its data and any backups of it are removed permanently.

So the only backup of your photos that will ever exist is the one you make.

**How big is it?** Today: a 13 MB database and 41 files totalling 31 MB. A whole backup
is roughly 45 MB and takes about a minute.

## One-off setup (about 15 minutes)

### 1. Install the PostgreSQL command line tools

The database copy is made by a program called `pg_dump`. This computer does not have it.

1. Go to **postgresql.org/download/windows** and download the installer.
2. Run it. When it asks which components to install, **untick everything except
   "Command Line Tools"**. (You do not need the database server itself.)
3. Choose version **17 or newer**. Your database is version 17; an older `pg_dump` will
   refuse to copy it.
4. Add it to the Windows PATH so the script can find it. The usual folder is
   `C:\Program Files\PostgreSQL\17\bin` (the number may differ):
   Start menu, type **environment variables**, open **Edit the system environment
   variables**, click **Environment Variables**, select **Path** under your user,
   click **Edit**, **New**, and paste that folder.
5. Close and reopen PowerShell, then check:

```powershell
pg_dump --version
```

It should print a version number of 17 or more.

### 2. Get your database password

1. Open the Supabase dashboard, then your project, then **Project Settings**, then
   **Database**.
2. You cannot read the existing password. Click **Reset database password** and save the
   new one in your password manager.

Resetting it is safe. I searched all of Scope's code: nothing uses the database password.
The app and its functions all connect with API keys instead.

### 3. Check everything is in place

From the Scope folder:

```powershell
powershell -ExecutionPolicy Bypass -File tools\backup-scope.ps1 -Check
```

You want every line to say `[OK]`. A line that says `[FIX]` tells you what to do. This
check downloads nothing and changes nothing.

## Making a backup

```powershell
powershell -ExecutionPolicy Bypass -File tools\backup-scope.ps1
```

It will:

1. Download every photo and PDF, and every signed copy of a report.
2. Ask for your database password. Typing is hidden and it is **not saved anywhere**.
3. Copy the database, then check the copy can be read back.
4. Tell you where the folder is, for example
   `Documents\Scope-Backups\2026-10-09_0930`.

**Then copy that whole folder somewhere else** (a USB stick, or Google Drive). A backup
that only lives on this computer protects you from the cloud failing, not from this
computer failing.

The script only ever downloads. It cannot change, delete or upload anything online.

### How often

* **Weekly**, on a day you will remember. Put a repeating reminder in your calendar.
* **Before** any change to the database (a migration).
* **After** a very big day of work.

Scope's Archive screen also shows "Last backup: N days ago". That is for the **Export**
button, which is a different, smaller backup (see below). It does not know about this one.

### How to tell it worked

Open the new folder. You should see:

* a file ending `.dump` (a few megabytes),
* a folder `inspection-media` with the photos in it,
* a folder `signed-copies` with the signed copies of reports in it (empty until a
  report has been signed online),
* a `README.txt`.

If there is a file called `INCOMPLETE.txt`, the backup did not finish. Delete that
folder and run it again.

## Making it automatic (weekly)

Do the three set-up steps above first, and make one backup by hand to prove it works.
Then, once:

1. Save the database password for the schedule. It asks you to type it (hidden). It is
   saved scrambled so that only **your Windows login on this computer** can unscramble
   it, in `%LOCALAPPDATA%\Scope-Backup`, outside the project and never inside a backup:

   `powershell -ExecutionPolicy Bypass -File tools\backup-scope.ps1 -SavePassword`

2. Test that the automatic version has everything it needs:

   `powershell -ExecutionPolicy Bypass -File tools\backup-scope.ps1 -Check -Unattended`

3. Switch on the weekly schedule (Sundays 10:00; if the computer is off it runs when
   next on). Add `-DryRun` first to see what it would do:

   `powershell -ExecutionPolicy Bypass -File tools\install-backup-schedule.ps1`

   Add `-CopyTo "D:\Backups"` (or a Google Drive / OneDrive folder) to also put a second
   copy somewhere else. **Do this**: a backup that only lives on this computer does not
   survive this computer failing.

What it does by itself:
* Runs only while you are logged in (that is what lets it unscramble the password).
* Keeps the newest 8 finished backups and removes older ones (`-Keep 0` keeps all).
  It only ever removes folders it made itself, and never the newest.
* Writes `backup.log`, and leaves **`LAST-BACKUP-OK.txt`** after a good run or
  **`BACKUP-FAILED.txt`** (with the reason) after a bad one, in `Documents\Scope-Backups`.
  **Look for these once a week**; nothing else tells you. A missing `LAST-BACKUP-OK.txt`
  date more than 8 days old means it is not running.
* If you change the database password in Supabase, run step 1 again.
* To stop it: `powershell -ExecutionPolicy Bypass -File tools\install-backup-schedule.ps1 -Remove`
  (to forget the password too, delete the `Scope-Backup` folder in `%LOCALAPPDATA%`).


## Getting it back

### The quick way: the Export file, inside the app
For the file made by **Export All Data** (jobs, reports, invoices, clients, enquiries,
safety statements; not photos): More > Saved reports > **Restore from a backup file**.
The app shows what it will add or update before it changes anything, never deletes,
never replaces a newer copy, and leaves anything you deleted on purpose deleted. When
you are signed in, the next sync sends restored records back to the cloud. This is the
right tool for a lost or reset phone, or records that went missing. It does not bring
back photos; for those, and for a whole-project recovery, use the steps below.

### The whole project: database and photos

**Do not wait until there is an emergency to find out whether this works.** A backup
nobody has restored is a hope, not a backup. Have a professional do a practice restore
into a spare free Supabase project once, and keep the notes.

What the backup contains: the whole database (jobs, reports, invoices, clients,
enquiries, safety statements, and the user accounts), every photo and PDF, and every
signed copy of a report.

What it does **not** contain, and must be re-created by hand:

* **Secrets.** The API keys set in Supabase (the AI keys, the email key, the text
  message keys, the inbound-text token). Keep these in your password manager.
* **Edge Function code.** That lives in the code repository, not the backup. Redeploy
  with `supabase functions deploy <name>`.
* **Supabase's own settings**, such as sign-in options and email templates.
* **Which Edge Functions have sign-in checking turned off.** That is recorded in
  `supabase/config.toml`, and applies when you deploy.

The shape of a restore, for whoever does it:

1. Create a new Supabase project.
2. Restore the dump into it with `pg_restore --no-owner --clean --if-exists -d <new
   connection string> <file>.dump`. It will print some warnings about Supabase's
   built-in parts; they are expected.
3. Upload the `inspection-media` folder back into a bucket of the same name, and the
   `signed-copies` folder into the **signed-copies** bucket.
4. Point the app at the new project: change the address and key in
   `supabase-config.js`, and the address in `portal-config.js`.
5. Set the secrets and redeploy the Edge Functions.

Step 3 is the fiddly one, because the restored database already lists the files. That is
the other reason to practise it once.

## About the Export button

The Archive screen's **Export All Data** button makes a quick text copy of jobs, reports,
invoices, clients, enquiries and safety statements, without photos. It is handy before a
risky edit, and on an iPhone it saves through the share sheet. **It is not a substitute
for this backup**, and nothing in the app can read it back in.

## Your other options

| Option | What you get | What it costs |
| --- | --- | --- |
| This runbook | A full copy including photos, whenever you run it | Free, and you have to remember |
| Supabase **Pro** plan | Daily automatic database backups kept for 7 days, and no project pausing | Paid monthly (check current pricing). **Still nothing for photos** |
| Both | Daily database backups, plus your own copy of the photos | Paid, plus the weekly job |

If you ever go on Pro, keep making the photo copy.

## Keep it private

The backup folder holds your clients' names, addresses, phone numbers and photographs
of the inside of their homes. Treat it as carefully as the app itself: do not email it,
and do not leave it on a shared computer.
