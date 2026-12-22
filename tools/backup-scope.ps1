<#
.SYNOPSIS
  Makes a dated copy of Scope's cloud data (the database and the photo files) on
  THIS computer.

.DESCRIPTION
  Why this exists: Scope's cloud is on Supabase's free plan, which takes no
  automatic backups, and no Supabase plan backs up the photo files. See
  .claude/internal/docs/BACKUP-RUNBOOK.md for the full explanation and how to restore.

  What it does, in order:
    1. Checks everything it needs is in place. With -Check it stops here.
    2. Downloads every file from the photo bucket, and every signed copy of a report
       from the signed-copies bucket (v245), each into its own folder.
    3. Dumps the database with pg_dump into one compressed file.
    4. Checks the dump can be read back (pg_restore --list).
    5. Writes a README.txt into the backup folder saying what it is.

  With -PhotosOnly it does something different and smaller (for when Supabase Pro
  backs up the database, which no plan does for photos):
    1. Checks the Supabase tool, the login and the folder. With -Check it stops here.
    2. Lists every file in the photo bucket, then in the signed-copies bucket (the
       signed copies of reports, kept for ever; v245). Each goes in its own folder:
       <Folder>\photos and <Folder>\signed-copies. Steps 3 to 5 apply to both.
    3. Downloads only the files that have no copy yet into ONE growing copy,
       <Folder>\photos, in the same folders as online. Each file is downloaded under
       a temporary name and renamed when complete, so a cut-off run never leaves a
       half photo that looks whole.
    4. Never deletes a copy because the file went from online, and never replaces a
       copy that has something in it.
    5. Leaves LAST-PHOTO-BACKUP-OK.txt (good) or PHOTO-BACKUP-FAILED.txt (bad) in
       the folder, and a line in photo-backup.log.

  What it will NOT do:
    * It never changes anything online. It only downloads. There is no upload,
      delete, update or restore anywhere in this file.
    * It never writes outside the backup folder.
    * It never stores your database password. It asks for it, keeps it in memory
      while pg_dump runs, and clears it.
    * It never prints client data. It prints counts and sizes.

.PARAMETER Check
  Run the checks and stop. Downloads nothing. Safe to run any time.

.PARAMETER Folder
  Where backups go. Default: Documents\Scope-Backups. Each run makes its own
  dated sub-folder, so nothing is ever overwritten.

.PARAMETER SavePassword
  One-off setup for automatic backups. Asks for the database password (hidden) and
  saves it, scrambled so that only YOUR Windows login on THIS computer can unscramble
  it, in %LOCALAPPDATA%Scope-Backup. Never in the project folder, never in a backup.
  Run it again to change the password. Delete that folder to forget it.

.PARAMETER Unattended
  For the scheduled task: no questions asked. Uses the saved password, writes a log
  (backup.log), and on any failure leaves BACKUP-FAILED.txt in the backup folder so a
  failed night is visible instead of silent. On success writes LAST-BACKUP-OK.txt.

.PARAMETER Keep
  After a successful backup, keep this many finished backups and remove older ones.
  Default 8 (about two months of weekly backups). 0 keeps everything. Only folders
  this script made (named like 2026-10-08_1030, holding a README.txt) are ever removed,
  and the newest is never removed.

.PARAMETER CopyTo
  A second place to copy each finished backup to (a USB drive, or a Google Drive or
  OneDrive folder). A backup on one computer does not survive that computer failing.

.PARAMETER Cli
  Path to supabase.exe if it is not in .tools\ next to this folder or on PATH.

.PARAMETER PhotosOnly
  Back up the photo files only, into one growing copy (see above). No database, no
  pg_dump, no password (also with -Unattended). Default folder:
  OneDrive\Scope-Photo-Backup when OneDrive is set up on this computer (so the copy
  also goes to your Microsoft cloud while OneDrive is running; the checks warn when it
  is not), otherwise Documents\Scope-Photo-Backup.
  -Folder chooses another place. -Keep and -CopyTo do not apply.
  Empty (0-byte) files online have nothing to copy: they are counted, not copied, and
  the dashboard's empty ".emptyFolderPlaceholder" folder markers are skipped.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\backup-scope.ps1 -Check

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\backup-scope.ps1

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\backup-scope.ps1 -PhotosOnly

.NOTES
  Written for Windows PowerShell 5.1 (the one that ships with Windows 10 and 11).
  Do not use syntax newer than that here: no ternary, no ??, no &&.
#>
[CmdletBinding()]
param(
  [switch]$Check,
  [switch]$SavePassword,
  [switch]$Unattended,
  [int]$Keep = 8,
  [string]$CopyTo,
  [string]$Folder = (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Scope-Backups'),
  [string]$Cli,
  [switch]$PhotosOnly
)

$ErrorActionPreference = 'Stop'

# The project root is the folder above tools\. The CLI finds the linked project
# through <root>\supabase\.temp, which is why it is passed as --workdir below.
$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$Bucket = 'inspection-media'
# v245 (audit DATA-3): the signed copies of reports, kept for ever. Backed up
# with the photos in both modes, into a folder of their own.
$SignedBucket = 'signed-copies'
$Problems = New-Object System.Collections.ArrayList
$ProblemFixes = New-Object System.Collections.ArrayList

# Photos only: its own default folder, and always a full path, because the CLI is
# run from inside the folder (see Invoke-PhotoCli) and a relative path would move.
$FolderGiven = $PSBoundParameters.ContainsKey('Folder')
if ($PhotosOnly) {
  if (-not $FolderGiven) {
    if ($env:OneDrive -and (Test-Path -LiteralPath $env:OneDrive)) { $Folder = Join-Path $env:OneDrive 'Scope-Photo-Backup' }
    else { $Folder = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Scope-Photo-Backup' }
  }
  $Folder = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Folder)
  # No trailing \ (except a bare drive like E:\): the retry line in the FAILED note
  # quotes it, and a \ before the closing quote breaks that command line.
  if ($Folder.Length -gt 3) { $Folder = $Folder.TrimEnd('\') }
}

function Write-Ok($text)  { Write-Host ('  [OK]  ' + $text) -ForegroundColor Green }
function Write-Warn($text, $how) {
  # A warning only: the backup still runs.
  Write-Host ('  [!]   ' + $text) -ForegroundColor Yellow
  if ($how) { Write-Host ('        ' + $how) -ForegroundColor Yellow }
}
function Write-Fix($text, $how) {
  Write-Host ('  [FIX] ' + $text) -ForegroundColor Yellow
  if ($how) { Write-Host ('        ' + $how) -ForegroundColor Yellow }
  [void]$Problems.Add($text)
  if ($how) { [void]$ProblemFixes.Add($how) }
}

# Where the saved password lives. DPAPI ties the scrambled text to this Windows
# user on this computer, so the file is useless if copied anywhere else.
$PwDir = Join-Path $env:LOCALAPPDATA 'Scope-Backup'
$PwFile = Join-Path $PwDir 'db-password.dat'
$LogFile = Join-Path $Folder 'backup.log'

function Write-Log($text) {
  # Only used for unattended runs, and only once the backup folder exists.
  try {
    if (-not (Test-Path $Folder)) { New-Item -ItemType Directory -Path $Folder -Force | Out-Null }
    Add-Content -Path $LogFile -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $text)
  } catch { }
}

function Stop-Failed($why) {
  # Unattended runs have nobody watching, so a failure must leave something a
  # person will notice. Never contains the password or any client data.
  Write-Log ('FAILED: ' + $why)
  try {
    if (-not (Test-Path $Folder)) { New-Item -ItemType Directory -Path $Folder -Force | Out-Null }
    Set-Content -Path (Join-Path $Folder 'BACKUP-FAILED.txt') -Value @(
      ('The automatic Scope backup failed on ' + (Get-Date -Format 'dddd d MMMM yyyy, h:mm tt') + '.'),
      '',
      $why,
      '',
      'No backup was made this time. See backup.log in this folder, or run the backup by hand:',
      '  powershell -ExecutionPolicy Bypass -File tools\backup-scope.ps1 -Check'
    )
  } catch { }
  exit 1
}

# ---------------------------------------------------------------------------
# Photos only (-PhotosOnly): helpers. One growing copy of the bucket lives in
# <Folder>\photos. These only ever download. Nothing here deletes or replaces a
# copy that has something in it, and nothing here sends anything to Supabase.
# ---------------------------------------------------------------------------
# A download in progress is called <name>.<process id>.scope-partial, next to where
# the file will go, and renamed when complete. Never a real file name.
$PartSuffix = '.scope-partial'
$PhotoMirror = Join-Path $Folder 'photos'
$PhotoLogFile = Join-Path $Folder 'photo-backup.log'
$PhotoOkFile = Join-Path $Folder 'LAST-PHOTO-BACKUP-OK.txt'
$PhotoFailFile = Join-Path $Folder 'PHOTO-BACKUP-FAILED.txt'
# The Supabase dashboard's "Create folder" leaves an empty file of this name. It is
# not a photo and has nothing in it, so it is skipped.
$FolderMarker = '.emptyFolderPlaceholder'
# Set by the folder check: '' (not in OneDrive), 'running' or 'stopped'.
$OneDriveState = ''

function Test-OneDriveRunning {
  # Is the OneDrive sync program running for this login? Without it, a folder inside
  # OneDrive stays on this computer only. (The tests point this at another program
  # name through SCOPE_PHOTO_BACKUP_TEST_ONEDRIVE_EXE; nothing else sets it.)
  $exe = 'OneDrive'
  if ($env:SCOPE_PHOTO_BACKUP_TEST_ONEDRIVE_EXE) { $exe = $env:SCOPE_PHOTO_BACKUP_TEST_ONEDRIVE_EXE }
  return [bool](Get-Process -Name $exe -ErrorAction SilentlyContinue)
}

function Write-PhotoLog($text) {
  try {
    [void][IO.Directory]::CreateDirectory($Folder)
    Add-Content -LiteralPath $PhotoLogFile -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $text)
  } catch { }
}

function Get-PhotoRetryLines {
  $cmd = '  powershell -ExecutionPolicy Bypass -File tools\backup-scope.ps1 -PhotosOnly'
  if ($FolderGiven) { $cmd += ' -Folder "' + $Folder + '"' }
  return @(('  cd "' + $Root + '"'), $cmd)
}

function Stop-PhotoFailed($what, $todo) {
  # Any failure, watched or not, leaves a plain note in the folder and exits 1.
  # Counts and plain words only: never a file name, client data or a password.
  # LAST-PHOTO-BACKUP-OK.txt is left alone: it still says when the last good run was.
  Write-PhotoLog ('FAILED: ' + $what)
  Write-Host ''
  Write-Host ('Photo backup FAILED. ' + $what) -ForegroundColor Red
  if ($todo) { Write-Host ('  What to do: ' + $todo) -ForegroundColor Yellow }
  try {
    [void][IO.Directory]::CreateDirectory($Folder)
    $lines = @(
      'THE SCOPE PHOTO BACKUP FAILED',
      '',
      ('When: ' + (Get-Date -Format 'dddd d MMMM yyyy, h:mm tt')),
      '',
      ('What went wrong: ' + $what),
      '',
      ('What to do: ' + $todo),
      '',
      'Photos already in the "photos" folder here are safe: nothing in this folder was',
      'deleted. Nothing online was changed either: the photo backup only ever downloads.',
      '',
      'To try again by hand, open PowerShell and run these two lines:'
    )
    $lines += @(Get-PhotoRetryLines)
    $lines += @(
      '',
      'When a run works, this file goes away and LAST-PHOTO-BACKUP-OK.txt is updated.',
      'More detail: photo-backup.log in this folder.'
    )
    Set-Content -LiteralPath $PhotoFailFile -Value $lines
  } catch { }
  exit 1
}

function Invoke-PhotoCli($workingDir, [string[]]$cliArgs) {
  # Runs the Supabase tool and hands back its exit code, its normal output and
  # its error output, separately. Optionally from inside $workingDir: the tool
  # reads a destination such as C:\... as a web address ("c:") and refuses it, so
  # downloads are given a plain file name relative to the folder it runs in.
  $ErrorActionPreference = 'Continue'
  $all = @()
  $global:LASTEXITCODE = -1
  $oldEnc = $null
  $pushed = $false
  try {
    try { $oldEnc = [Console]::OutputEncoding; [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { $oldEnc = $null }
    if ($workingDir) { Push-Location -LiteralPath $workingDir; $pushed = $true }
    $all = @(& $Cli @cliArgs 2>&1)
  } catch {
    $all = @($_)
  } finally {
    if ($pushed) { Pop-Location }
    if ($null -ne $oldEnc) { try { [Console]::OutputEncoding = $oldEnc } catch { } }
  }
  $code = $global:LASTEXITCODE
  $out = @($all | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] } | ForEach-Object { [string]$_ })
  $err = @($all | Where-Object { $_ -is [System.Management.Automation.ErrorRecord] } | ForEach-Object { $_.ToString() })
  return @{ Code = $code; Out = $out; Err = $err }
}

function Get-SafeErrorText($lines) {
  # For the log only: the tool's error, minus anything that looks like a path or
  # a web address, so no file name ever lands in the log.
  $t = (@($lines) -join ' ') -replace '\s+', ' '
  $t = $t -replace 'ss://\S*', '<path>'
  $t = $t -replace '\S*[\\/]\S*', '<path>'
  $t = $t.Trim()
  if ($t.Length -gt 240) { $t = $t.Substring(0, 240) + '...' }
  return $t
}

function Get-PhotoAdvice($text) {
  # Paths and web addresses out first, so a file name can never steer the advice.
  $text = ([string]$text) -replace 'ss://\S*', ' ' -replace '\S*[\\/]\S*', ' '
  if ($text -match '(?i)UnauthorizedAccessException|Access to the path|used by another process|not enough space|disk is full|IOException|\bEACCES\b|\bEPERM\b|\bENOSPC\b|\bEBUSY\b|no space left|could not save the file|could not prepare the folder|a folder on this computer') {
    return 'This computer would not let the files be saved in the backup folder (no permission, a full disk, or the folder is in use). Check the folder and the free space, or choose another place with -Folder, then run the photo backup again by hand (below).'
  }
  if ($text -match '(?i)log ?in|logged|access token|unauthori[sz]ed|\b401\b|\b403\b|jwt|credential|forbidden') {
    return ('Your Supabase sign-in on this computer has probably run out. Open PowerShell and run  cd "' + $Root + '"  then  .tools\supabase.exe login  and sign in. Then run the photo backup again by hand (below).')
  }
  if ($text -match '(?i)enotfound|getaddrinfo|network|timed? ?out|econn|fetch failed|socket|dns|unreachable|paused') {
    return 'Supabase could not be reached. Check the internet connection. If that is fine, the Supabase project may be paused or down: look at the Supabase dashboard. Then run the photo backup again by hand (below).'
  }
  return 'Run the photo backup again by hand (below). If it fails again, show photo-backup.log in this folder to whoever looks after Scope''s set-up.'
}

function Test-PhotoKey($rel) {
  # Can this online name be saved as a file on Windows, safely inside the copy?
  foreach ($seg in $rel.Split('/')) {
    if ($seg -eq '' -or $seg -eq '.' -or $seg -eq '..') { return $false }
    if ($seg -match '[<>:"|?*\\\x00-\x1f]') { return $false }
    if ($seg.EndsWith('.') -or $seg.EndsWith(' ')) { return $false }
    if ($seg.EndsWith($PartSuffix)) { return $false }
  }
  return $true
}

function ConvertFrom-PhotoList($lines) {
  # "storage ls -r ss:///<bucket>/" gives every file as /<bucket>/<folder>/.../<name>:
  # as JSON {"paths":[...]} with --output-format json, or one per line as plain text.
  # Folders are walked by the tool itself; an empty bucket gives nothing (or "<bucket>/").
  # Dashboard folder markers (empty, not photos) are left out.
  $raw = $null
  foreach ($l in @($lines)) {
    $s = ([string]$l).Trim()
    if ($s.StartsWith('{') -and $s.EndsWith('}')) {
      try {
        $obj = $s | ConvertFrom-Json
        if ($obj.PSObject.Properties['paths']) { $raw = @($obj.paths) }
      } catch { }
    }
  }
  if ($null -eq $raw) {
    $raw = @(@($lines) | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_.StartsWith('/') -or $_.StartsWith($Bucket + '/') })
    $other = @(@($lines) | Where-Object { ([string]$_).Trim() -ne '' })
    if ($raw.Count -eq 0 -and $other.Count -gt 0) { return @{ Ok = $false } }
  }
  $keys = New-Object System.Collections.ArrayList
  $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
  $bad = 0
  foreach ($p in $raw) {
    $s = ([string]$p).Trim().TrimStart('/')
    if (-not $s.StartsWith($Bucket + '/', [StringComparison]::Ordinal)) {
      if ($s -ne '' -and $s -ne $Bucket) { $bad++ }
      continue
    }
    $rel = $s.Substring($Bucket.Length + 1)
    if ($rel -eq '' -or $rel.EndsWith('/')) { continue }
    if ($rel.Substring($rel.LastIndexOf('/') + 1) -eq $FolderMarker) { continue }
    if (-not (Test-PhotoKey $rel)) { $bad++; continue }
    if ($seen.Add($rel)) { [void]$keys.Add($rel) }
  }
  return @{ Ok = $true; List = $keys; Bad = $bad }
}

function Get-MirrorFiles {
  # Every file in the copy, not counting downloads still in progress.
  if (-not (Test-Path -LiteralPath $PhotoMirror)) { return @() }
  return @(Get-ChildItem -LiteralPath $PhotoMirror -Recurse -File -ErrorAction SilentlyContinue | Where-Object { -not $_.Name.EndsWith($PartSuffix) })
}

function Save-OnePhoto($key) {
  # Download one file under a temporary name, then rename it into place. A copy
  # that has something in it is never replaced; an empty one may be.
  $local = Join-Path $PhotoMirror ($key -replace '/', '\')
  $dir = Split-Path -Parent $local
  $leaf = Split-Path -Leaf $local
  $tmpLeaf = $leaf + '.' + $PID + $PartSuffix
  $tmp = Join-Path $dir $tmpLeaf
  if (Test-Path -LiteralPath $local -PathType Container) {
    return @{ Ok = $false; Bytes = 0; Err = @('a folder on this computer already has that name') }
  }
  try {
    [void][IO.Directory]::CreateDirectory($dir)
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force }
  } catch {
    return @{ Ok = $false; Bytes = 0; Err = @('could not prepare the folder on this computer: ' + $_.Exception.Message) }
  }
  $r = Invoke-PhotoCli $dir @('storage', 'cp', ('ss:///' + $Bucket + '/' + $key), $tmpLeaf, '--linked', '--experimental', '--workdir', $Root)
  $size = -1
  if (Test-Path -LiteralPath $tmp) { $size = (Get-Item -LiteralPath $tmp).Length }
  if ($r.Code -eq 0 -and $size -eq 0) {
    # The tool worked and the file online has nothing in it (0 bytes). There is
    # nothing to keep, so nothing is saved (a copy is never an empty file); it is
    # counted as "empty online" and simply looked at again next time.
    try { Remove-Item -LiteralPath $tmp -Force } catch { }
    return @{ Ok = $true; Bytes = 0; Empty = $true }
  }
  if ($r.Code -ne 0 -or $size -le 0) {
    try { if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force } } catch { }
    $why = @($r.Err)
    if ($r.Code -eq 0) { $why = @('the Supabase tool said the download worked but saved nothing') }
    if ($why.Count -eq 0) { $why = @('the Supabase tool stopped with code ' + $r.Code) }
    return @{ Ok = $false; Bytes = 0; Err = $why }
  }
  try {
    if (Test-Path -LiteralPath $local) {
      if ((Get-Item -LiteralPath $local).Length -gt 0) {
        # Another run got there first. Keep what is there.
        Remove-Item -LiteralPath $tmp -Force
        return @{ Ok = $true; Bytes = 0 }
      }
      Remove-Item -LiteralPath $local -Force
    }
    [IO.File]::Move($tmp, $local)
  } catch {
    try { if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force } } catch { }
    return @{ Ok = $false; Bytes = 0; Err = @('could not save the file on this computer: ' + $_.Exception.Message) }
  }
  return @{ Ok = $true; Bytes = $size }
}

# One-off setup: remember the database password, scrambled, for the schedule.
if ($SavePassword) {
  Write-Host ''
  Write-Host 'Save the database password for automatic backups' -ForegroundColor Cyan
  Write-Host '  Find it: Supabase dashboard > Project Settings > Database.'
  Write-Host '  Typing is hidden. It is saved scrambled so only your Windows login on this'
  Write-Host ('  computer can read it, in ' + $PwDir + ' (outside the project).')
  $pw = Read-Host '  Database password' -AsSecureString
  if ($pw.Length -lt 1) { Write-Host 'Nothing typed. Nothing saved.' -ForegroundColor Yellow; exit 1 }
  New-Item -ItemType Directory -Path $PwDir -Force | Out-Null
  $pw | ConvertFrom-SecureString | Set-Content -Path $PwFile
  Write-Host ''
  Write-Host 'Saved. Next: run  tools\backup-scope.ps1 -Check -Unattended  to test it.' -ForegroundColor Green
  exit 0
}

# ---------------------------------------------------------------------------
# 1. Pre-flight checks. Nothing here changes anything or reads client data.
# ---------------------------------------------------------------------------
Write-Host ''
if ($PhotosOnly) { Write-Host 'Scope photo backup - checking everything is in place' -ForegroundColor Cyan }
else { Write-Host 'Scope backup - checking everything is in place' -ForegroundColor Cyan }
Write-Host ''

# The Supabase command-line tool.
if (-not $Cli) {
  $candidate = Join-Path $Root '.tools\supabase.exe'
  if (Test-Path $candidate) { $Cli = $candidate }
  else {
    $onPath = Get-Command supabase -ErrorAction SilentlyContinue
    if ($onPath) { $Cli = $onPath.Source }
  }
}
if ($Cli -and (Test-Path $Cli)) {
  # A full path, so it still works when the tool is run from another folder.
  $Cli = (Resolve-Path -LiteralPath $Cli).ProviderPath
  if ($PhotosOnly) {
    # Through Invoke-PhotoCli, so a notice the tool prints on its error output (an
    # update notice, say) cannot stop the nightly photo copy before it starts.
    $vr = Invoke-PhotoCli $null @('--version')
    $cliVersion = [string](@($vr.Out | Where-Object { $_.Trim() -ne '' }) | Select-Object -First 1)
    if ($cliVersion -eq '') { $cliVersion = 'unknown' }
  } else {
    $cliVersion = (& $Cli --version) 2>&1 | Select-Object -First 1
  }
  Write-Ok ('Supabase tool found (version ' + $cliVersion + ')')
} else {
  Write-Fix 'The Supabase tool (supabase.exe) was not found.' 'Put it in the .tools folder, or pass -Cli "C:\path\to\supabase.exe".'
}

# Which project, from the link the CLI already holds.
$refFile = Join-Path $Root 'supabase\.temp\project-ref'
$pgVersionFile = Join-Path $Root 'supabase\.temp\postgres-version'
$poolerFile = Join-Path $Root 'supabase\.temp\pooler-url'
$ProjectRef = $null
if (Test-Path $refFile) {
  $ProjectRef = (Get-Content $refFile -Raw).Trim()
  Write-Ok ('Linked to project ' + $ProjectRef)
} else {
  Write-Fix 'This folder is not linked to a Supabase project.' 'Run:  .tools\supabase.exe link --project-ref <your project ref>'
}

# Logged in, and the photo bucket visible. Lists bucket NAMES only.
if ($Cli -and $ProjectRef -and $PhotosOnly) {
  # Judged by the exit code and the bucket name only, so a notice on the tool's
  # error output does not count as "cannot reach Supabase".
  $bl = Invoke-PhotoCli $null @('storage', 'ls', 'ss:///', '--linked', '--experimental', '--workdir', $Root)
  if ($bl.Code -eq 0 -and ((@($bl.Out) -join "`n") -match [regex]::Escape($Bucket))) { Write-Ok ('Logged in, and the photo bucket "' + $Bucket + '" is visible') }
  elseif ($bl.Code -eq 0) { Write-Fix 'Could not see the photo bucket.' 'Run:  .tools\supabase.exe login   (then run this again)' }
  else { Write-Fix 'Could not reach Supabase.' 'Check the internet connection, then run:  .tools\supabase.exe login' }
  # v245 (DATA-3): the signed copies are backed up too.
  if ($bl.Code -eq 0 -and ((@($bl.Out) -join "`n") -match [regex]::Escape($SignedBucket))) { Write-Ok ('The signed copies bucket "' + $SignedBucket + '" is visible') }
  elseif ($bl.Code -eq 0) { Write-Fix ('Could not see the signed copies bucket "' + $SignedBucket + '".') 'Run:  .tools\supabase.exe login   (then run this again)' }
} elseif ($Cli -and $ProjectRef) {
  try {
    $buckets = (& $Cli storage ls 'ss:///' --linked --experimental --workdir $Root) 2>&1 | Out-String
    if ($buckets -match [regex]::Escape($Bucket)) { Write-Ok ('Logged in, and the photo bucket "' + $Bucket + '" is visible') }
    else { Write-Fix 'Could not see the photo bucket.' 'Run:  .tools\supabase.exe login   (then run this again)' }
    # v245 (DATA-3): the signed copies are backed up too.
    if ($buckets -match [regex]::Escape($SignedBucket)) { Write-Ok ('The signed copies bucket "' + $SignedBucket + '" is visible') }
    elseif ($buckets -match [regex]::Escape($Bucket)) { Write-Fix ('Could not see the signed copies bucket "' + $SignedBucket + '".') 'Run:  .tools\supabase.exe login   (then run this again)' }
  } catch {
    Write-Fix 'Could not reach Supabase.' 'Check the internet connection, then run:  .tools\supabase.exe login'
  }
}

# The database checks. -PhotosOnly needs none of them: no pg_dump, no address.
if (-not $PhotosOnly) {
  # pg_dump and pg_restore, and that pg_dump is new enough. pg_dump refuses to dump
  # a server newer than itself, so an old copy fails with a confusing message.
  $serverMajor = $null
  if (Test-Path $pgVersionFile) {
    $serverMajor = [int]((Get-Content $pgVersionFile -Raw).Trim().Split('.')[0])
  }
  $pgDump = Get-Command pg_dump -ErrorAction SilentlyContinue
  $pgRestore = Get-Command pg_restore -ErrorAction SilentlyContinue
  if ($pgDump -and $pgRestore) {
    $localText = (& pg_dump --version) 2>&1 | Out-String
    $m = [regex]::Match($localText, '(\d+)(\.\d+)*')
    $localMajor = if ($m.Success) { [int]$m.Groups[1].Value } else { 0 }
    if ($serverMajor -and $localMajor -lt $serverMajor) {
      # Both arguments parenthesised: unparenthesised, PowerShell reads each + as a
      # separate argument and the message comes out as a list of fragments.
      Write-Fix ('pg_dump is version ' + $localMajor + ' but the database is version ' + $serverMajor + '.') ('Install PostgreSQL ' + $serverMajor + ' or newer (command line tools only). See .claude/internal/docs/BACKUP-RUNBOOK.md, step 1.')
    } else {
      Write-Ok ('pg_dump and pg_restore found (version ' + $localMajor + ', database is ' + $serverMajor + ')')
    }
  } else {
    Write-Fix 'pg_dump / pg_restore are not installed.' 'See .claude/internal/docs/BACKUP-RUNBOOK.md, step 1. It is a one-off install of the PostgreSQL command line tools.'
  }

  # Connection details, minus the password (which is never stored anywhere).
  $DbHost = $null; $DbPort = '5432'; $DbUser = $null; $DbName = 'postgres'
  if (Test-Path $poolerFile) {
    $url = (Get-Content $poolerFile -Raw).Trim()
    $um = [regex]::Match($url, '^postgres(?:ql)?://([^:@/]+)(?::[^@]*)?@([^:/]+)(?::(\d+))?/(.+)$')
    if ($um.Success) {
      $DbUser = $um.Groups[1].Value; $DbHost = $um.Groups[2].Value
      if ($um.Groups[3].Success) { $DbPort = $um.Groups[3].Value }
      $DbName = $um.Groups[4].Value
      Write-Ok ('Database address known (' + $DbHost + ')')
    }
  }
  if (-not $DbHost) { Write-Fix 'Could not work out the database address.' 'Re-link the project:  .tools\supabase.exe link --project-ref <ref>' }
}

# Somewhere to put it, with room. The whole backup is tens of megabytes today.
try {
  # Checking must not leave anything behind, so the folder is only CREATED when a
  # real backup runs. Here it is enough that the place it would go exists.
  $anchor = $Folder
  while ($anchor -and -not (Test-Path $anchor)) { $anchor = Split-Path -Parent $anchor }
  if (-not $anchor) { throw 'no such drive' }
  $freeGb = [math]::Round((Get-Item $anchor).PSDrive.Free / 1GB, 1)
  if ($freeGb -lt 1) { Write-Fix ('Only ' + $freeGb + ' GB free where backups go.') 'Choose another place with -Folder.' }
  elseif ($PhotosOnly) {
    $where = ''
    if ($env:OneDrive -and $Folder.StartsWith($env:OneDrive.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
      # Inside OneDrive only reaches the cloud while the OneDrive program runs.
      if (Test-OneDriveRunning) { $OneDriveState = 'running'; $where = ' - inside OneDrive, so it also goes to your Microsoft cloud' }
      else { $OneDriveState = 'stopped'; $where = ' - inside OneDrive' }
    }
    Write-Ok ('Photos will be copied to ' + $PhotoMirror + ' (' + $freeGb + ' GB free)' + $where)
    if ($OneDriveState -eq 'stopped') {
      Write-Warn 'OneDrive is not running on this computer right now, so for now the copy is on this computer only.' 'To also keep it in your Microsoft cloud, start OneDrive (Start menu > OneDrive) and sign in.'
    }
  }
  else { Write-Ok ('Backups will go in ' + $Folder + ' (' + $freeGb + ' GB free)') }
} catch {
  Write-Fix ('Cannot use ' + $Folder) 'Choose another place with -Folder.'
}

# Automatic runs cannot ask for the password, so it must already be saved.
# The photo backup has no password at all.
if ($Unattended -and -not $PhotosOnly) {
  if (Test-Path $PwFile) { Write-Ok 'A saved database password is in place' }
  else { Write-Fix 'No saved database password for automatic backups.' 'Run once:  powershell -ExecutionPolicy Bypass -File tools\backup-scope.ps1 -SavePassword' }
}

Write-Host ''
if ($Problems.Count -gt 0) {
  Write-Host ($Problems.Count.ToString() + ' thing(s) to sort out before a backup can run.') -ForegroundColor Yellow
  if ($PhotosOnly -and -not $Check) {
    $todo = ($ProblemFixes -join ' Also: ')
    if ($todo -match '\.tools\\') { $todo = 'In PowerShell, first run  cd "' + $Root + '"  then: ' + $todo }
    Stop-PhotoFailed ('The checks before copying found a problem: ' + ($Problems -join ' Also: ')) $todo
  }
  if ($Unattended -and -not $Check) { Stop-Failed ('Set-up problems: ' + ($Problems -join ' | ')) }
  exit 1
}
if ($Check) {
  if ($PhotosOnly) { Write-Host 'Everything is in place. Run without -Check to copy the photos.' -ForegroundColor Green }
  else { Write-Host 'Everything is in place. Run without -Check to make a backup.' -ForegroundColor Green }
  exit 0
}

# ---------------------------------------------------------------------------
# Photos only: copy the files that have no copy yet. Then stop.
# v245 (audit DATA-3): two buckets, each into its own folder here, by the same
# rules: the photos (inspection-media, into "photos") and the signed copies of
# reports (signed-copies, into "signed-copies"), which Scope keeps for ever and
# which no Supabase plan backs up. The photos go first. A bucket with no signed
# copies in it yet is fine; an empty list of photos never is.
# ---------------------------------------------------------------------------
if ($PhotosOnly) {
  $Sets = @(
    @{ Bucket = 'inspection-media'; Mirror = (Join-Path $Folder 'photos'); Signed = $false },
    @{ Bucket = $SignedBucket; Mirror = (Join-Path $Folder $SignedBucket); Signed = $true }
  )
  foreach ($set in $Sets) {
    try {
      [void][IO.Directory]::CreateDirectory($set.Mirror)
    } catch {
      Stop-PhotoFailed ('Could not create the folder ' + $set.Mirror + '.') 'Choose another place with -Folder, or check the drive is plugged in and has room.'
    }
  }
  Write-PhotoLog ('Starting photo backup into ' + $PhotoMirror + ' and ' + $Sets[1].Mirror)
  Write-Host ('Copying new photos into ' + $PhotoMirror) -ForegroundColor Cyan
  Write-Host ('and new signed copies of reports into ' + $Sets[1].Mirror) -ForegroundColor Cyan

  $Done = New-Object System.Collections.ArrayList
  foreach ($set in $Sets) {
    # The helpers above read these two.
    $Bucket = $set.Bucket
    $PhotoMirror = $set.Mirror
    $signed = [bool]$set.Signed
    $kind = 'photos'
    if ($signed) { $kind = 'signed copies' }
    $photosNote = ''
    if ($signed -and $Done.Count -gt 0) { $photosNote = (' The new photos were copied and kept (' + $Done[0].Copied + ').') }

    # Part-downloads left by a run that was cut off. Only our own temporary names,
    # and only old ones, so a run still going at the same moment is not disturbed.
    try {
      $stale = @(Get-ChildItem -LiteralPath $PhotoMirror -Recurse -File -Filter ('*' + $PartSuffix) -ErrorAction SilentlyContinue |
        Where-Object { $_.Name.EndsWith($PartSuffix) -and $_.LastWriteTime -lt (Get-Date).AddHours(-2) })
      foreach ($s in $stale) { Remove-Item -LiteralPath $s.FullName -Force -ErrorAction SilentlyContinue }
    } catch { }

    $localBefore = @(Get-MirrorFiles)

    # The list of everything online. Lists only; changes nothing. The trailing / matters:
    # without it the tool lists every BUCKET whose name starts with the bucket's name.
    if ($signed) { Write-Host '  Getting the list of signed copies online...' }
    else { Write-Host '  Getting the list of files online...' }
    $list = Invoke-PhotoCli $null @('storage', 'ls', '-r', ('ss:///' + $Bucket + '/'), '--linked', '--experimental', '--workdir', $Root, '--output-format', 'json')
    if ($list.Code -ne 0) {
      Write-PhotoLog ('Listing failed (' + $kind + ', code ' + $list.Code + '): ' + (Get-SafeErrorText $list.Err))
      if ($signed) { Stop-PhotoFailed ('Could not get the list of signed copies of reports from Supabase, so no signed copy was copied.' + $photosNote) (Get-PhotoAdvice ((@($list.Err) + @($list.Out)) -join ' ')) }
      Stop-PhotoFailed 'Could not get the list of photos from Supabase, so nothing was copied.' (Get-PhotoAdvice ((@($list.Err) + @($list.Out)) -join ' '))
    }
    $parsed = ConvertFrom-PhotoList $list.Out
    if (-not $parsed.Ok) {
      if ($signed) { Stop-PhotoFailed ('The list of signed copies from Supabase was not in a form this script understands (the Supabase tool may have changed), so no signed copy was copied.' + $photosNote) 'Show photo-backup.log and this note to whoever looks after Scope''s set-up. The copies already here are safe.' }
      Stop-PhotoFailed 'The list of photos from Supabase was not in a form this script understands (the Supabase tool may have changed), so nothing was copied.' 'Show photo-backup.log and this note to whoever looks after Scope''s set-up. The copies already here are safe.'
    }
    $keys = @($parsed.List)
    if ($keys.Count -eq 0) {
      # Never "nothing new, all fine" when the list is wrong. The photos bucket is
      # never empty; the signed copies bucket may be (none signed online yet), but
      # not once this folder holds copies of some.
      if ($localBefore.Count -gt 0) {
        if ($signed) { Stop-PhotoFailed ('Supabase listed no signed copies at all, but this folder already holds ' + $localBefore.Count + ' backed-up signed copies. The list must be wrong, so no signed copy was copied.' + $photosNote) (Get-PhotoAdvice ((@($list.Err) + @($list.Out)) -join ' ')) }
        Stop-PhotoFailed ('Supabase listed no photos at all, but this folder already holds ' + $localBefore.Count + ' backed-up files. The list must be wrong, so nothing was copied.') (Get-PhotoAdvice ((@($list.Err) + @($list.Out)) -join ' '))
      }
      if (-not $signed) { Stop-PhotoFailed 'Supabase listed no photos at all, so nothing was copied.' (Get-PhotoAdvice ((@($list.Err) + @($list.Out)) -join ' ')) }
    }

    # Which ones have no copy yet? An empty file counts as no copy.
    $missing = New-Object System.Collections.ArrayList
    foreach ($k in $keys) {
      $p = Join-Path $PhotoMirror ($k -replace '/', '\')
      $item = Get-Item -LiteralPath $p -ErrorAction SilentlyContinue
      if ($null -eq $item -or $item.PSIsContainer -or $item.Length -le 0) { [void]$missing.Add($k) }
    }
    $alreadyCount = $keys.Count - $missing.Count

    # Download them one at a time (each takes the Supabase tool a few seconds).
    $copied = 0; $copiedBytes = [long]0; $failed = 0; $firstErr = $null
    $emptyOnline = 0
    $emptySet = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    $i = 0
    if ($missing.Count -gt 0) {
      if ($signed) { Write-Host ('  ' + $keys.Count + ' signed copies online, ' + $missing.Count + ' not backed up yet. Copying them (a few seconds each)...') }
      else { Write-Host ('  ' + $keys.Count + ' files online, ' + $missing.Count + ' not backed up yet. Copying them (a few seconds each)...') }
    }
    foreach ($k in $missing) {
      $i++
      if ($missing.Count -le 20 -or ($i % 5) -eq 0 -or $i -eq $missing.Count) {
        Write-Host ('  Copying ' + $i + ' of ' + $missing.Count + '...')
      }
      $r = Save-OnePhoto $k
      if ($r.Ok) {
        if ($r.Empty) { $emptyOnline++; [void]$emptySet.Add($k) }
        elseif ($r.Bytes -gt 0) { $copied++; $copiedBytes += $r.Bytes }
      } else {
        $failed++
        if ($null -eq $firstErr) { $firstErr = @($r.Err) }
      }
    }

    # Check the result against the list, file by file.
    $have = 0
    $keySet = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    foreach ($k in $keys) {
      [void]$keySet.Add($k)
      $item = Get-Item -LiteralPath (Join-Path $PhotoMirror ($k -replace '/', '\')) -ErrorAction SilentlyContinue
      if ($null -ne $item -and -not $item.PSIsContainer -and $item.Length -gt 0) { $have++ }
      elseif ($emptySet.Contains($k)) { $have++ }
    }
    $localAfter = @(Get-MirrorFiles)
    $keptOld = 0
    foreach ($f in $localAfter) {
      $rel = $f.FullName.Substring($PhotoMirror.Length).TrimStart('\') -replace '\\', '/'
      if (-not $keySet.Contains($rel)) { $keptOld++ }
    }
    $folderBytes = ($localAfter | Measure-Object -Property Length -Sum).Sum
    if ($null -eq $folderBytes) { $folderBytes = 0 }
    [void]$Done.Add(@{
      Signed = $signed; Online = $keys.Count; Already = $alreadyCount; Copied = $copied
      CopiedMb = [math]::Round($copiedBytes / 1MB, 1); Empty = $emptyOnline; Failed = $failed
      FirstErr = $firstErr; KeptOld = $keptOld; Files = $localAfter.Count
      FolderMb = [math]::Round($folderBytes / 1MB, 1); Have = $have; Bad = [int]$parsed.Bad
    })
  }
  # Back to the photos for what follows.
  $Bucket = 'inspection-media'
  $PhotoMirror = $Sets[0].Mirror
  $ph = $Done[0]
  $sc = $Done[1]

  Write-Host ''
  Write-Host ('  Files online:                ' + $ph.Online)
  Write-Host ('  Already backed up:           ' + $ph.Already)
  Write-Host ('  Copied now:                  ' + $ph.Copied + ' (' + $ph.CopiedMb + ' MB)')
  if ($ph.Empty -gt 0) { Write-Host ('  Empty online (0 bytes):      ' + $ph.Empty + ' (nothing in them to copy)') }
  if ($ph.Failed -gt 0) { Write-Host ('  Could not be copied:         ' + $ph.Failed) -ForegroundColor Red }
  Write-Host ('  Kept here, no longer online: ' + $ph.KeptOld)
  Write-Host ('  Backup folder now holds:     ' + $ph.Files + ' files, ' + $ph.FolderMb + ' MB')
  $scLine = ('  Signed copies of reports:    ' + $sc.Online + ' online, ' + $sc.Already + ' had a copy already, ' + $sc.Copied + ' copied this run (' + $sc.CopiedMb + ' MB)')
  if ($sc.Empty -gt 0) { $scLine += (', ' + $sc.Empty + ' empty with nothing to copy') }
  $scLine += (', ' + $sc.KeptOld + ' kept here that are gone online; the folder holds ' + $sc.Files + ' files, ' + $sc.FolderMb + ' MB')
  Write-Host $scLine
  if ($sc.Failed -gt 0) { Write-Host ('  Signed copies that could not be copied: ' + $sc.Failed) -ForegroundColor Red }

  $summary = ('online ' + $ph.Online + ', already ' + $ph.Already + ', copied ' + $ph.Copied + ' (' + $ph.CopiedMb + ' MB), empty-online ' + $ph.Empty + ', failed ' + $ph.Failed + ', kept-not-online ' + $ph.KeptOld + ', folder ' + $ph.Files + ' files ' + $ph.FolderMb + ' MB')
  $summary += ('; signed copies: online ' + $sc.Online + ', already ' + $sc.Already + ', copied ' + $sc.Copied + ' (' + $sc.CopiedMb + ' MB), empty-online ' + $sc.Empty + ', failed ' + $sc.Failed + ', kept-not-online ' + $sc.KeptOld + ', folder ' + $sc.Files + ' files ' + $sc.FolderMb + ' MB')
  $whats = @()
  $firstErr = $null
  foreach ($d in $Done) {
    if ($d.Failed -gt 0 -or $d.Bad -gt 0 -or $d.Have -lt $d.Online) {
      $short = $d.Online - $d.Have
      if ($d.Signed) { $w = ($short.ToString() + ' of the ' + $d.Online + ' signed copies online could not be copied this time (' + $d.Copied + ' were copied fine and kept).') }
      else { $w = ($short.ToString() + ' of the ' + $d.Online + ' files online could not be copied this time (' + $d.Copied + ' were copied fine and kept).') }
      if ($d.Bad -gt 0) { $w += (' ' + $d.Bad + ' file(s) online have names this computer cannot save.') }
      $whats += $w
      if ($null -eq $firstErr -and $null -ne $d.FirstErr) { $firstErr = $d.FirstErr }
    }
  }
  if ($whats.Count -gt 0) {
    Write-PhotoLog ('Counts: ' + $summary + ', bad names ' + $ph.Bad + ' / ' + $sc.Bad)
    if ($null -ne $firstErr) { Write-PhotoLog ('First error: ' + (Get-SafeErrorText $firstErr)) }
    $advice = 'Run the photo backup again by hand (below). If the same files fail again, show photo-backup.log to whoever looks after Scope''s set-up.'
    if ($null -ne $firstErr) { $advice = Get-PhotoAdvice ($firstErr -join ' ') }
    Stop-PhotoFailed ($whats -join ' ') $advice
  }

  # A good run: leave a plain sign, and take away an old failure note.
  $allLine = 'Every file online has a copy here. Files deleted online are kept here.'
  $emptyNote = ''
  if ($ph.Empty -gt 0) {
    $allLine = ('Every file online has a copy here, except ' + $ph.Empty + ' empty one(s) with nothing in them to copy. Files deleted online are kept here.')
    $emptyNote = (' (' + $ph.Empty + ' of them empty, with nothing in them to copy)')
  }
  $cloudLines = @()
  if ($OneDriveState -eq 'running') { $cloudLines = @('This folder is inside OneDrive, so it also goes to your Microsoft cloud.') }
  if ($OneDriveState -eq 'stopped') {
    $cloudLines = @(
      'NOTE: OneDrive was not running during this run, so this copy may be on this computer only.',
      'Start OneDrive (Start menu > OneDrive) and sign in so it also goes to your Microsoft cloud.'
    )
  }
  try {
    Remove-Item -LiteralPath $PhotoFailFile -Force -ErrorAction SilentlyContinue
    $ok = @(
      'SCOPE PHOTO BACKUP - LAST GOOD RUN',
      '',
      ('When: ' + (Get-Date -Format 'dddd d MMMM yyyy, h:mm tt')),
      ('Files online (photos and PDFs): ' + $ph.Online),
      ('Already backed up before this run: ' + $ph.Already),
      ('Copied this run: ' + $ph.Copied + ' (' + $ph.CopiedMb + ' MB)')
    )
    if ($ph.Empty -gt 0) { $ok += ('Empty files online (0 bytes, nothing to copy): ' + $ph.Empty) }
    $ok += @(
      ('Kept here that are no longer online: ' + $ph.KeptOld),
      ('The "photos" folder here now holds ' + $ph.Files + ' files, ' + $ph.FolderMb + ' MB.'),
      '',
      ('Signed copies of reports online: ' + $sc.Online + '. Downloaded this run: ' + $sc.Copied + ' (' + $sc.CopiedMb + ' MB). Kept here that are gone online: ' + $sc.KeptOld + '.'),
      ('The "' + $SignedBucket + '" folder here now holds ' + $sc.Files + ' files, ' + $sc.FolderMb + ' MB.'),
      '',
      $allLine
    )
    $ok += $cloudLines
    $ok += 'This folder holds clients'' photos and signed reports. Keep it private.'
    Set-Content -LiteralPath $PhotoOkFile -Value $ok
  } catch { }
  Write-PhotoLog ('OK: ' + $summary)
  if ($OneDriveState -eq 'stopped') { Write-PhotoLog 'Note: OneDrive was not running, so the copy may be on this computer only.' }
  Write-Host ''
  if ($ph.Copied -eq 0) { Write-Host ('Photo backup complete. Nothing new to copy: all ' + $ph.Online + ' files online were already backed up' + $emptyNote + '.') -ForegroundColor Green }
  else { Write-Host ('Photo backup complete. All ' + $ph.Online + ' files online are backed up' + $emptyNote + '.') -ForegroundColor Green }
  Write-Host ('Signed copies of reports: all ' + $sc.Online + ' online have a copy here (' + $sc.Copied + ' new).') -ForegroundColor Green
  if ($OneDriveState -eq 'stopped') {
    Write-Warn 'OneDrive is not running, so for now this copy is on this computer only.' 'Start OneDrive (Start menu > OneDrive) and sign in so it also goes to your Microsoft cloud.'
  }
  exit 0
}

# ---------------------------------------------------------------------------
# 2. The backup. From here on, files are written, but only inside $dest.
# ---------------------------------------------------------------------------
# Local time, so the folder name matches the clock on the wall.
$stamp = Get-Date -Format 'yyyy-MM-dd_HHmm'
$dest = Join-Path $Folder $stamp

try {
  New-Item -ItemType Directory -Path $dest -Force | Out-Null
  $incomplete = Join-Path $dest 'INCOMPLETE.txt'
  Set-Content -Path $incomplete -Value 'This backup did not finish. Do not rely on it. Delete this folder and run the backup again.'
  if ($Unattended) { Write-Log ('Starting backup ' + $stamp) }

  Write-Host ('Making backup in ' + $dest) -ForegroundColor Cyan

  # --- Photo files ---------------------------------------------------------
  Write-Host '  Downloading photo files...'
  $mediaDir = Join-Path $dest $Bucket
  # The Supabase tool reads a destination such as C:\... as a web address ("c:")
  # and refuses it, so it is run from inside $dest and given the plain folder name.
  Push-Location -LiteralPath $dest
  try { & $Cli storage cp -r ('ss:///' + $Bucket) $Bucket --linked --experimental --workdir $Root }
  finally { Pop-Location }
  if ($LASTEXITCODE -ne 0) { throw 'Downloading the photo files failed. Nothing was changed online. Run it again.' }
  $files = @(Get-ChildItem -Path $mediaDir -Recurse -File -ErrorAction SilentlyContinue)
  $mediaBytes = ($files | Measure-Object -Property Length -Sum).Sum
  if ($null -eq $mediaBytes) { $mediaBytes = 0 }
  Write-Ok ('Photo files: ' + $files.Count + ' files, ' + [math]::Round($mediaBytes / 1MB, 1) + ' MB')

  # --- Signed copies of reports (v245, audit DATA-3) ------------------------
  # Kept for ever by Scope, and backed up by no Supabase plan. Listed first: a
  # bucket with nothing in it yet has nothing to download (and the tool is not
  # asked to copy an empty bucket), and what comes down is checked against the
  # list. Into its own folder, signed-copies, in the same folders as online.
  Write-Host '  Downloading signed copies of reports...'
  $signedDir = Join-Path $dest $SignedBucket
  $photoBucket = $Bucket
  $Bucket = $SignedBucket
  try {
    $sl = Invoke-PhotoCli $null @('storage', 'ls', '-r', ('ss:///' + $SignedBucket + '/'), '--linked', '--experimental', '--workdir', $Root, '--output-format', 'json')
    if ($sl.Code -ne 0) { throw 'Getting the list of signed copies failed. Nothing was changed online. Run it again.' }
    $sp = ConvertFrom-PhotoList $sl.Out
  } finally { $Bucket = $photoBucket }
  if (-not $sp.Ok) { throw 'The list of signed copies was not in a form this script understands. Nothing was changed online.' }
  $signedKeys = @($sp.List)
  if ($signedKeys.Count -gt 0) {
    $sr = Invoke-PhotoCli $dest @('storage', 'cp', '-r', ('ss:///' + $SignedBucket), $SignedBucket, '--linked', '--experimental', '--workdir', $Root)
    if ($sr.Code -ne 0) { throw 'Downloading the signed copies failed. Nothing was changed online. Run it again.' }
  } else {
    [void][IO.Directory]::CreateDirectory($signedDir)
  }
  $short = 0
  foreach ($k in $signedKeys) {
    if (-not (Test-Path -LiteralPath (Join-Path $signedDir ($k -replace '/', '\')) -PathType Leaf)) { $short++ }
  }
  if ($short -gt 0) { throw ($short.ToString() + ' of the ' + $signedKeys.Count + ' signed copies online did not download. Nothing was changed online. Run it again.') }
  $signedFiles = @(Get-ChildItem -LiteralPath $signedDir -Recurse -File -ErrorAction SilentlyContinue)
  $signedBytes = ($signedFiles | Measure-Object -Property Length -Sum).Sum
  if ($null -eq $signedBytes) { $signedBytes = 0 }
  Write-Ok ('Signed copies of reports: ' + $signedFiles.Count + ' files, ' + [math]::Round($signedBytes / 1MB, 1) + ' MB')

  # --- Database ------------------------------------------------------------
  $dumpFile = Join-Path $dest ('scope-database-' + $stamp + '.dump')
  if ($Unattended) {
    # The scrambled password saved by -SavePassword. Only this Windows user on
    # this computer can unscramble it.
    $secure = (Get-Content $PwFile -Raw).Trim() | ConvertTo-SecureString
  } else {
    Write-Host ''
    Write-Host '  The database needs its password (Supabase dashboard > Project Settings > Database).'
    Write-Host '  Typing is hidden, and it is not saved anywhere.'
    $secure = Read-Host '  Database password' -AsSecureString
  }
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try {
    $env:PGPASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    Write-Host '  Dumping the database...'
    # -Fc: compressed, and readable by pg_restore. --no-owner / --no-privileges:
    # the dump holds the data and structure, not who owned what on the old server,
    # so it restores cleanly into a fresh project.
    & pg_dump -h $DbHost -p $DbPort -U $DbUser -d $DbName -Fc --no-owner --no-privileges -f $dumpFile
    if ($LASTEXITCODE -ne 0) { throw 'pg_dump failed. The most common cause is a wrong or changed database password (run -SavePassword again). Nothing was changed online.' }
  } finally {
    # Gone from memory and from the environment whatever happened above.
    $env:PGPASSWORD = $null
    if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
  }

  # --- Does the dump actually read back? -----------------------------------
  if (-not (Test-Path $dumpFile) -or (Get-Item $dumpFile).Length -lt 1024) { throw 'The database dump is missing or empty.' }
  $entries = @(& pg_restore --list $dumpFile 2>$null | Where-Object { $_ -match '^\d+;' })
  if ($LASTEXITCODE -ne 0 -or $entries.Count -lt 10) { throw 'The database dump could not be read back. Do not rely on this backup.' }
  Write-Ok ('Database: ' + [math]::Round((Get-Item $dumpFile).Length / 1MB, 1) + ' MB, ' + $entries.Count + ' items, reads back correctly')

  # --- A note inside the folder, so it explains itself in two years --------
  $readme = @(
    'SCOPE BACKUP',
    ('Made: ' + (Get-Date -Format 'dddd d MMMM yyyy, h:mm tt') + ' (this computer''s clock)'),
    ('Project: ' + $ProjectRef),
    '',
    'What is in here:',
    ('  ' + (Split-Path -Leaf $dumpFile) + '   the whole database (jobs, reports, invoices, clients, enquiries,'),
    '                                  safety statements, and the user accounts), compressed.',
    ('  ' + $Bucket + '\          every photo and PDF file, in the same folders as online.'),
    ('  ' + $SignedBucket + '\             the signed copy of every report, in the same folders as online.'),
    '',
    'To restore: see .claude/internal/docs/BACKUP-RUNBOOK.md, "Getting it back". In short, create a NEW Supabase',
    'project, restore the .dump file into it with pg_restore, and upload both folders of files',
    'back, each into a bucket of the same name.',
    '',
    'This folder holds your clients'' names, addresses and photos. Keep it private.',
    'A backup that lives only on this computer protects you from the cloud failing, not from',
    'this computer failing. Copy the whole folder somewhere else as well.'
  )
  Set-Content -Path (Join-Path $dest 'README.txt') -Value $readme
  Remove-Item $incomplete
} catch {
  $why = $_.Exception.Message
  if ($Unattended) { Stop-Failed $why }
  throw
}

# From here the backup itself is finished and good. Everything below is
# housekeeping, and a problem in it must not turn a good backup into a "failure".
$notes = New-Object System.Collections.ArrayList

# --- A second copy somewhere else -------------------------------------------
if ($CopyTo) {
  try {
    if (-not (Test-Path $CopyTo)) { New-Item -ItemType Directory -Path $CopyTo -Force | Out-Null }
    Copy-Item -Path $dest -Destination $CopyTo -Recurse -Force
    Write-Ok ('Second copy made in ' + $CopyTo)
  } catch {
    [void]$notes.Add('The second copy to ' + $CopyTo + ' failed: ' + $_.Exception.Message)
  }
}

# --- Tidy old backups -------------------------------------------------------
# Only folders THIS script made: dated name, with a README.txt, and no
# INCOMPLETE.txt. The newest is always kept. Anything else is left alone.
if ($Keep -gt 0) {
  try {
    $mine = @(Get-ChildItem -Path $Folder -Directory |
      Where-Object { $_.Name -match '^\d{4}-\d{2}-\d{2}_\d{4}$' -and (Test-Path (Join-Path $_.FullName 'README.txt')) -and -not (Test-Path (Join-Path $_.FullName 'INCOMPLETE.txt')) } |
      Sort-Object Name -Descending)
    if ($mine.Count -gt $Keep) {
      $old = $mine | Select-Object -Skip $Keep
      foreach ($o in $old) { Remove-Item -Path $o.FullName -Recurse -Force }
      Write-Ok ('Removed ' + @($old).Count + ' old backup(s); keeping the newest ' + $Keep)
    }
  } catch {
    [void]$notes.Add('Tidying old backups failed: ' + $_.Exception.Message)
  }
}

# --- Leave a plain sign that it worked --------------------------------------
try {
  Remove-Item (Join-Path $Folder 'BACKUP-FAILED.txt') -ErrorAction SilentlyContinue
  $okLines = @(('Last good backup: ' + (Get-Date -Format 'dddd d MMMM yyyy, h:mm tt')), ('Folder: ' + $dest))
  foreach ($n in $notes) { $okLines += ('Note: ' + $n) }
  Set-Content -Path (Join-Path $Folder 'LAST-BACKUP-OK.txt') -Value $okLines
} catch { }
if ($Unattended) {
  Write-Log ('Backup complete: ' + $dest)
  foreach ($n in $notes) { Write-Log ('Note: ' + $n) }
}

Write-Host ''
Write-Host 'Backup complete.' -ForegroundColor Green
Write-Host ('  ' + $dest)
foreach ($n in $notes) { Write-Host ('  Note: ' + $n) -ForegroundColor Yellow }
if (-not $CopyTo) {
  Write-Host '  Now copy that folder somewhere else too (a USB stick, or Google Drive).' -ForegroundColor Yellow
}
exit 0
