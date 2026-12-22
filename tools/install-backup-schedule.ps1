<#
.SYNOPSIS
  Sets up (or removes) the weekly automatic Scope backup in Windows Task Scheduler.

.DESCRIPTION
  Creates one scheduled task, "Scope weekly backup", that runs
  tools\backup-scope.ps1 -Unattended every Sunday at 10:00 as YOU (so it can read
  the password saved by  backup-scope.ps1 -SavePassword  and use your Supabase login).

  If the computer is off at 10:00 the task runs as soon as it is next on
  (StartWhenAvailable). It runs only while you are logged in, because that is what
  lets it unscramble the saved password; it will not run on a locked-out machine.

  Do these in order, once:
    1. powershell -ExecutionPolicy Bypass -File tools\backup-scope.ps1 -Check
    2. powershell -ExecutionPolicy Bypass -File tools\backup-scope.ps1 -SavePassword
    3. powershell -ExecutionPolicy Bypass -File tools\backup-scope.ps1 -Check -Unattended
    4. powershell -ExecutionPolicy Bypass -File tools\install-backup-schedule.ps1

  It changes one thing on this computer: that single scheduled task. It does not
  touch Supabase.

.PARAMETER Remove
  Delete the scheduled task.

.PARAMETER DryRun
  Show what would be created and create nothing.

.PARAMETER Day
  Day of the week. Default Sunday.

.PARAMETER At
  Time of day, 24-hour. Default 10:00.

.PARAMETER CopyTo
  Passed through to the backup: a second place to copy each backup to.

.PARAMETER PhotosOnly
  Set up (or with -Remove, remove) a SEPARATE task, "Scope photo backup", that runs
  tools\backup-scope.ps1 -PhotosOnly -Unattended EVERY DAY at 20:00 (-At changes the
  time), or as soon as the computer is next on. It needs no saved password. It never
  touches the weekly task above. -Folder says where the photo copy goes (default:
  OneDrive\Scope-Photo-Backup, or Documents\Scope-Photo-Backup without OneDrive).
    powershell -ExecutionPolicy Bypass -File tools\install-backup-schedule.ps1 -PhotosOnly -DryRun
    powershell -ExecutionPolicy Bypass -File tools\install-backup-schedule.ps1 -PhotosOnly

.PARAMETER Folder
  With -PhotosOnly: where the photo copy goes.

.NOTES
  Windows PowerShell 5.1. ASCII only.
#>
[CmdletBinding()]
param(
  [switch]$Remove,
  [switch]$DryRun,
  [string]$Day = 'Sunday',
  [string]$At = '10:00',
  [string]$CopyTo,
  [switch]$PhotosOnly,
  [string]$Folder
)

$ErrorActionPreference = 'Stop'
$TaskName = 'Scope weekly backup'
$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$Script = Join-Path $Root 'tools\backup-scope.ps1'

# ---------------------------------------------------------------------------
# Photos only: a separate daily task. Everything for it is in this block, and it
# ends the script, so the weekly task below is never looked at or changed.
# ---------------------------------------------------------------------------
if ($PhotosOnly) {
  $PhotoTask = 'Scope photo backup'
  if (-not $PSBoundParameters.ContainsKey('At')) { $At = '20:00' }
  if (-not $Folder) {
    if ($env:OneDrive -and (Test-Path -LiteralPath $env:OneDrive)) { $Folder = Join-Path $env:OneDrive 'Scope-Photo-Backup' }
    else { $Folder = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Scope-Photo-Backup' }
  }
  # A full path, and no trailing \ (a trailing \ before the closing quote would
  # break the command line).
  $Folder = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Folder)
  if ($Folder.Length -gt 3) { $Folder = $Folder.TrimEnd('\') }

  if ($Remove) {
    $existing = Get-ScheduledTask -TaskName $PhotoTask -ErrorAction SilentlyContinue
    if (-not $existing) { Write-Host 'There is no automatic photo backup scheduled. Nothing to remove.'; exit 0 }
    if ($DryRun) { Write-Host ('Would remove the scheduled task "' + $PhotoTask + '". The weekly backup task, if any, would be left alone.'); exit 0 }
    Unregister-ScheduledTask -TaskName $PhotoTask -Confirm:$false
    Write-Host ('Removed "' + $PhotoTask + '". Photos copied so far are untouched.') -ForegroundColor Green
    exit 0
  }

  if (-not (Test-Path $Script)) { throw ('Cannot find ' + $Script) }
  if ($CopyTo) { Write-Host '-CopyTo is not used with -PhotosOnly (the photo copy is one growing folder; put it in OneDrive or on another drive with -Folder).' -ForegroundColor Yellow }

  # A bare drive (E:\) keeps its \, and a \ just before the closing quote would turn
  # into a quote on the command line (E:"). Doubled, powershell.exe reads it as E:\.
  $folderArg = $Folder
  if ($folderArg.EndsWith('\')) { $folderArg += '\' }
  # Hidden window, so a console does not pop up every evening. Results go to files.
  $photoArgs = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $Script + '" -PhotosOnly -Unattended -Folder "' + $folderArg + '"'
  $photoAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $photoArgs -WorkingDirectory $Root
  $photoTrigger = New-ScheduledTaskTrigger -Daily -At $At
  $photoSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew
  $photoMe = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  $photoPrincipal = New-ScheduledTaskPrincipal -UserId $photoMe -LogonType Interactive -RunLevel Limited

  Write-Host ''
  Write-Host 'Automatic photo backup schedule' -ForegroundColor Cyan
  Write-Host ('  Task:     ' + $PhotoTask)
  Write-Host ('  When:     every day at ' + $At + ' (or when the computer is next on)')
  Write-Host ('  Runs as:  ' + $photoMe + ' (only while logged in)')
  Write-Host ('  Copy in:  ' + (Join-Path $Folder 'photos'))
  Write-Host ('  Command:  powershell.exe ' + $photoArgs)
  Write-Host ('  The weekly task "' + $TaskName + '" is not changed.')
  Write-Host ''

  if ($DryRun) { Write-Host 'Dry run: nothing was created.' -ForegroundColor Yellow; exit 0 }

  Register-ScheduledTask -TaskName $PhotoTask -Action $photoAction -Trigger $photoTrigger -Settings $photoSettings -Principal $photoPrincipal -Description 'Daily copy of new Scope photos to this computer. Only downloads; never changes anything online. See .claude/internal/docs/BACKUP-RUNBOOK.md.' -Force | Out-Null
  Write-Host ('Scheduled. Next run: ' + (Get-ScheduledTaskInfo -TaskName $PhotoTask).NextRunTime) -ForegroundColor Green
  Write-Host ('To check later: look for LAST-PHOTO-BACKUP-OK.txt (good) or PHOTO-BACKUP-FAILED.txt (bad) in ' + $Folder)
  Write-Host 'To remove it:   powershell -ExecutionPolicy Bypass -File tools\install-backup-schedule.ps1 -Remove -PhotosOnly'
  exit 0
}

if ($Remove) {
  $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if (-not $existing) { Write-Host 'There is no automatic backup scheduled. Nothing to remove.'; exit 0 }
  if ($DryRun) { Write-Host ('Would remove the scheduled task "' + $TaskName + '".'); exit 0 }
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Host ('Removed "' + $TaskName + '". Backups made so far are untouched.') -ForegroundColor Green
  exit 0
}

if (-not (Test-Path $Script)) { throw ('Cannot find ' + $Script) }
$pwFile = Join-Path $env:LOCALAPPDATA 'Scope-Backup\db-password.dat'
if (-not (Test-Path $pwFile) -and -not $DryRun) {
  throw 'No saved database password yet. Run backup-scope.ps1 -SavePassword first (step 2 above), then try again.'
}

$argText = '-NoProfile -ExecutionPolicy Bypass -File "' + $Script + '" -Unattended'
if ($CopyTo) { $argText += ' -CopyTo "' + $CopyTo + '"' }

$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argText -WorkingDirectory $Root
$trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek $Day -At $At
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew
$me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive -RunLevel Limited

Write-Host ''
Write-Host 'Automatic backup schedule' -ForegroundColor Cyan
Write-Host ('  Task:     ' + $TaskName)
Write-Host ('  When:     every ' + $Day + ' at ' + $At + ' (or when the computer is next on)')
Write-Host ('  Runs as:  ' + $me + ' (only while logged in)')
Write-Host ('  Command:  powershell.exe ' + $argText)
Write-Host ''

if ($DryRun) { Write-Host 'Dry run: nothing was created.' -ForegroundColor Yellow; exit 0 }

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Weekly copy of Scope''s database and photos to this computer. See .claude/internal/docs/BACKUP-RUNBOOK.md.' -Force | Out-Null
$t = Get-ScheduledTask -TaskName $TaskName
Write-Host ('Scheduled. Next run: ' + (Get-ScheduledTaskInfo -TaskName $TaskName).NextRunTime) -ForegroundColor Green
Write-Host 'To check later: look for LAST-BACKUP-OK.txt (good) or BACKUP-FAILED.txt (bad) in Documents\Scope-Backups.'
Write-Host 'To remove it:   powershell -ExecutionPolicy Bypass -File tools\install-backup-schedule.ps1 -Remove'
