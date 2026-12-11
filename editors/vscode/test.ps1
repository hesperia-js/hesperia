param(
  [string]$CodePath = (Join-Path $env:LOCALAPPDATA 'Programs\Microsoft VS Code\Code.exe'),
  [string]$ExtensionPath = '',
  [string]$TestHostPath = '',
  [string]$VsixPath = '',
  [string]$InstalledProjectPath = '',
  [string]$NativeEslintVsixPath = '',
  [string]$NativeOxlintVsixPath = '',
  [string]$ReceiptPath = ''
)
$ErrorActionPreference = 'Stop'
function Get-FileSha256([string]$Path) {
  $stream = [System.IO.File]::OpenRead($Path)
  $hasher = [System.Security.Cryptography.SHA256]::Create()

  try {
    return [BitConverter]::ToString($hasher.ComputeHash($stream)).Replace('-', '').ToLowerInvariant()
  } finally {
    $stream.Dispose()
    $hasher.Dispose()
  }
}

if (-not (Test-Path -LiteralPath $CodePath)) { throw 'VS Code is required. Supply its Code.exe path with -CodePath.' }

$extensionRoot = [System.IO.Path]::GetFullPath($PSScriptRoot)
$testExtensionRoot = if ($ExtensionPath) { [System.IO.Path]::GetFullPath($ExtensionPath) } else { $extensionRoot }
$testHost = if ($TestHostPath) { [System.IO.Path]::GetFullPath($TestHostPath) } else { Join-Path $testExtensionRoot 'dist\test-host.cjs' }
$packageRoot = [System.IO.Path]::GetFullPath((Join-Path $extensionRoot '..\..'))
$temporaryBase = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
$testRoot = Join-Path $temporaryBase ('hesperia-vscode-' + [guid]::NewGuid().ToString('N'))
$testRoot = [System.IO.Path]::GetFullPath($testRoot)

if (-not $testRoot.StartsWith($temporaryBase, [StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid test workspace path.' }

$coverageEnabled = -not [string]::IsNullOrWhiteSpace($env:HESPERIA_EDITOR_COVERAGE_CONFIG)
$installedMode = -not [string]::IsNullOrWhiteSpace($VsixPath)
$nativeEslintMode = -not [string]::IsNullOrWhiteSpace($NativeEslintVsixPath)
$nativeOxlintMode = -not [string]::IsNullOrWhiteSpace($NativeOxlintVsixPath)
if ($nativeEslintMode -and $nativeOxlintMode) { throw 'Select exactly one native lint engine per editor process.' }
if ($nativeOxlintMode -and (-not $installedMode -or -not $TestHostPath -or [string]::IsNullOrWhiteSpace($ReceiptPath))) { throw 'The native Oxlint cold case requires an installed VSIX, mode-specific host, and receipt.' }
if ($nativeOxlintMode -and -not ([System.IO.Path]::GetFullPath($TestHostPath)).Equals([System.IO.Path]::GetFullPath((Join-Path $extensionRoot 'tests\native-eslint-host.cjs')), [StringComparison]::OrdinalIgnoreCase)) { throw 'The native Oxlint cold case requires the pinned host.' }

if ($installedMode -ne (-not [string]::IsNullOrWhiteSpace($InstalledProjectPath))) { throw 'Supply both -VsixPath and -InstalledProjectPath for installed-artifact acceptance.' }

if ($nativeEslintMode -and (-not $installedMode -or -not $TestHostPath)) { throw 'The native ESLint cold case requires an installed Hesperia VSIX and its mode-specific host.' }

if ($nativeEslintMode -and [string]::IsNullOrWhiteSpace($ReceiptPath)) { throw 'The native ESLint cold case requires an independent receipt path.' }

if ($nativeEslintMode -and -not ([System.IO.Path]::GetFullPath($TestHostPath)).Equals([System.IO.Path]::GetFullPath((Join-Path $extensionRoot 'tests\native-eslint-host.cjs')), [StringComparison]::OrdinalIgnoreCase)) { throw 'The native ESLint cold case requires the pinned mode-specific Hesperia test host.' }

if ($installedMode -and ($coverageEnabled -or $ExtensionPath)) { throw 'Installed-artifact acceptance requires the ordinary host and cannot use an extension development override or coverage instrumentation.' }

$coverageOutput = $env:HESPERIA_EDITOR_COVERAGE_OUTPUT_DIR
$processEvents = [System.Collections.Generic.List[object]]::new()
$ownedProcessIds = @{}
$creationTimeToleranceTicks = 10
$observerStartedAt = [DateTime]::UtcNow.ToString('o')
$codeLaunchPid = 0
$forcedCleanup = $false
$cleanupFailures = [System.Collections.Generic.List[object]]::new()
$observerCleanupErrors = [System.Collections.Generic.List[string]]::new()
$ownerAdmissionDiagnostics = [System.Collections.Generic.List[object]]::new()
$ownerAdmissionFailures = [System.Collections.Generic.List[object]]::new()
$treeSweepDiagnostics = [System.Collections.Generic.List[object]]::new()
$ownerAdmissionKeys = @{}
$ownerReceiptParseFailures = 0
$ownerReceiptConfig = $null
$nextTreeSweepAt = [DateTime]::MinValue
$treeSweepIntervalMilliseconds = 500
$observerReceiveCalls = 0
$treeSweepsDeferredUntilOwners = 0
$treeSweepsDeferredUntilLauncherExit = 0
$treeSweepPerformedAfterLauncherExit = $false
$testBudgetSeconds = if ($coverageEnabled) { 120 } else { 45 }
$nativeLanguageServerAckWritten = $false
$nativeLanguageServerAckErrors = [System.Collections.Generic.List[string]]::new()
$fixtureProcessScopeEvidence = $null
$testFailureMessage = ''
$verificationControl = ''

if ($coverageEnabled) {
  Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class HesperiaNativeProcess {
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetProcessTimes(IntPtr handle, out long creation, out long exit, out long kernel, out long user);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetExitCodeProcess(IntPtr handle, out uint code);
  public static bool HasExited(IntPtr handle) {
    uint result = WaitForSingleObject(handle, 0);
    if (result == 0) return true;
    if (result == 258) return false;
    throw new Win32Exception(Marshal.GetLastWin32Error());
  }
  public static DateTime CreationTime(IntPtr handle) {
    long creation, exit, kernel, user;
    if (!GetProcessTimes(handle, out creation, out exit, out kernel, out user))
      throw new Win32Exception(Marshal.GetLastWin32Error());
    if (creation <= 0) throw new InvalidOperationException("Kernel process creation time is invalid.");
    return DateTime.FromFileTimeUtc(creation);
  }
  public static DateTime ExitTime(IntPtr handle) {
    if (!HasExited(handle)) throw new InvalidOperationException("Kernel process has not exited.");
    long creation, exit, kernel, user;
    if (!GetProcessTimes(handle, out creation, out exit, out kernel, out user))
      throw new Win32Exception(Marshal.GetLastWin32Error());
    if (exit <= 0 || exit < creation) throw new InvalidOperationException("Kernel process exit time is invalid.");
    return DateTime.FromFileTimeUtc(exit);
  }
  public static int ExitCode(IntPtr handle) {
    if (!HasExited(handle)) throw new InvalidOperationException("Kernel process has not exited.");
    uint code;
    if (!GetExitCodeProcess(handle, out code)) throw new Win32Exception(Marshal.GetLastWin32Error());
    return unchecked((int)code);
  }
}
'@

  $ownerReceiptConfigPath = $env:HESPERIA_EDITOR_COVERAGE_CONFIG
  $ownerReceiptConfigText = Get-Content -LiteralPath $ownerReceiptConfigPath -Raw
  $ownerReceiptConfig = $ownerReceiptConfigText | ConvertFrom-Json

  if (
    $ownerReceiptConfig.format -ne 'hesperia-editor-coverage-config' -or
    $ownerReceiptConfig.version -ne 1 -or
    [string]::IsNullOrWhiteSpace([string]$ownerReceiptConfig.runId) -or
    [string]::IsNullOrWhiteSpace([string]$ownerReceiptConfig.populationFingerprint)
  ) { throw 'Editor coverage configuration is invalid for native owner observation.' }

  if ($null -ne $ownerReceiptConfig.verificationControl) {
    if ([string]$ownerReceiptConfig.verificationControl -notin @('kill-extension-host', 'kill-language-server')) {
      throw 'Editor native verification control is invalid.'
    }

    $verificationControl = [string]$ownerReceiptConfig.verificationControl
  }
}

function Test-SameNativeCreationTime([datetime]$Left, [datetime]$Right) {
  return [Math]::Abs(($Left.ToUniversalTime() - $Right.ToUniversalTime()).Ticks) -le $script:creationTimeToleranceTicks
}

function Test-RetainedHandleGeneration([object]$Record) {
  if (-not $Record.attached -or $null -eq $Record.processHandle) { return $false }

  try {
    if ([HesperiaNativeProcess]::HasExited($Record.nativeHandle)) { return $false }

    return Test-SameNativeCreationTime ([HesperiaNativeProcess]::CreationTime($Record.nativeHandle)) ([datetime]$Record.creationTime)
  } catch { return $false }
}

function Get-LiveRetainedProcessSnapshot([object]$Record, [hashtable]$SnapshotByPid) {
  if (-not $Record.attached -or $null -eq $Record.processHandle) { return $null }

  try {
    $Record.processHandle.Refresh()

    if ([HesperiaNativeProcess]::HasExited($Record.nativeHandle)) { return $null }

    $handleCreationTime = [HesperiaNativeProcess]::CreationTime($Record.nativeHandle)

    if (-not (Test-SameNativeCreationTime $handleCreationTime ([datetime]$Record.creationTime))) {
      throw ('Retained process handle creation identity changed for PID ' + $Record.pid)
    }

    $snapshot = if ($null -ne $SnapshotByPid) {
      $SnapshotByPid[[string]$Record.pid]
    } else {
      Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $($Record.pid)" -ErrorAction Stop
    }

    if ($null -eq $snapshot) { return $null }

    $snapshotCreationTime = ([datetime]$snapshot.CreationDate).ToUniversalTime()

    $mismatchFields = @()

    if (-not (Test-SameNativeCreationTime $handleCreationTime $snapshotCreationTime)) { $mismatchFields += 'creationTime' }

    if ([int]$snapshot.ParentProcessId -ne [int]$Record.parentPid) { $mismatchFields += 'parentPid' }

    if ([string]::Compare([string]$snapshot.Name, [string]$Record.processName, $true) -ne 0) { $mismatchFields += 'name' }

    if ($snapshot.ExecutablePath -and [string]::Compare([string]$snapshot.ExecutablePath, [string]$Record.executablePath, $true) -ne 0) { $mismatchFields += 'executablePath' }

    if ($snapshot.CommandLine -and [string]$snapshot.CommandLine -cne [string]$Record.commandLine) { $mismatchFields += 'commandLine' }

    if ($mismatchFields.Count -gt 0) {
      throw ('Current process snapshot does not match the retained handle for PID ' + $Record.pid + ' (' + ($mismatchFields -join ', ') + ')')
    }

    if (-not $snapshot.ExecutablePath -or -not $snapshot.CommandLine) { return $null }

    $Record.processHandle.Refresh()

    if ([HesperiaNativeProcess]::HasExited($Record.nativeHandle)) { return $null }

    return $snapshot
  } catch {
    try {
      $Record.processHandle.Refresh()

      if ([HesperiaNativeProcess]::HasExited($Record.nativeHandle)) { return $null }
    } catch { }

    throw ('Could not verify retained process identity ' + $Record.pid + ': ' + $_.Exception.Message)
  }
}

function Get-AttachedChildRecord([object]$Parent, [object]$ProcessInfo, [datetime]$ParentCreationTime, [hashtable]$SnapshotByPid) {
  $processId = [int]$ProcessInfo.ProcessId
  $processHandle = $null
  $currentChild = $null
  $handleCreationTime = $null

  try {
    $processHandle = [System.Diagnostics.Process]::GetProcessById($processId)
    $null = $processHandle.Handle

    $processHandle.Refresh()

    if ([HesperiaNativeProcess]::HasExited($processHandle.Handle)) {
      $processHandle.Dispose();

      return $null
    }

    $handleCreationTime = [HesperiaNativeProcess]::CreationTime($processHandle.Handle)

    if (
      -not (Test-SameNativeCreationTime $handleCreationTime ([datetime]$ProcessInfo.CreationDate).ToUniversalTime()) -or
      $handleCreationTime.AddTicks($script:creationTimeToleranceTicks) -lt $ParentCreationTime
    ) {
      $processHandle.Dispose()

      return $null
    }

    $currentChild = if ($null -ne $SnapshotByPid) {
      $SnapshotByPid[[string]$processId]
    } else {
      Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $processId" -ErrorAction Stop
    }

    if (
      $null -eq $currentChild -or
      [int]$currentChild.ParentProcessId -ne [int]$Parent.pid -or
      -not (Test-SameNativeCreationTime $handleCreationTime ([datetime]$currentChild.CreationDate).ToUniversalTime()) -or
      [string]::IsNullOrWhiteSpace([string]$currentChild.ExecutablePath) -or
      [string]::IsNullOrWhiteSpace([string]$currentChild.CommandLine)
    ) {
      $processHandle.Dispose()

      return $null
    }
  } catch {
    if ($null -ne $processHandle) { $processHandle.Dispose() }

    return $null
  }

  if ($null -eq (Get-LiveRetainedProcessSnapshot $Parent $SnapshotByPid)) {
    $processHandle.Dispose()

    return $null
  }

  $processHandle.Refresh()

  if ([HesperiaNativeProcess]::HasExited($processHandle.Handle)) {
    $processHandle.Dispose()

    return $null
  }

  return [pscustomobject]@{
    pid = $processId
    parentPid = [int]$currentChild.ParentProcessId
    processName = [string]$currentChild.Name
    executablePath = [string]$currentChild.ExecutablePath
    commandLine = [string]$currentChild.CommandLine
    creationTime = $handleCreationTime.ToString('o')
    attached = $true
    attachedAt = [DateTime]::UtcNow.ToString('o')
    exitObserved = $false
    exitObservedAt = ''
    processExitTime = ''
    exitCode = $null
    processHandle = $processHandle
    nativeHandle = $processHandle.Handle
  }
}

function Get-ProcessEventByPid([int]$ProcessId) {
  $matches = @($processEvents | Where-Object { [int]$_.pid -eq $ProcessId })

  if ($matches.Count -gt 1) { throw ('Native process observer has duplicate records for PID ' + $ProcessId) }

  if ($matches.Count -eq 1) { return $matches[0] }

  return $null
}

function Get-OrAttachOwnedProcess([int]$ProcessId, [int[]]$VisitedPids) {
  if ($ProcessId -le 0) { throw ('Native owner ancestry contains invalid PID ' + $ProcessId) }

  if ($ProcessId -in $VisitedPids) { throw ('Native owner ancestry contains a cycle at PID ' + $ProcessId) }

  $existing = Get-ProcessEventByPid $ProcessId

  if ($null -ne $existing) { return $existing }

  $root = Get-ProcessEventByPid $codeLaunchPid

  if ($null -eq $root -or -not $root.attached -or $null -eq $root.processHandle) {
    throw 'Native owner ancestry cannot be attached without the retained isolated VS Code launcher.'
  }

  $processInfo = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction Stop

  if ($null -eq $processInfo) { throw ('Receipt hinted PID is no longer present for live native attachment: ' + $ProcessId) }

  $creationTime = ([datetime]$processInfo.CreationDate).ToUniversalTime()

  if ($creationTime.AddTicks($creationTimeToleranceTicks) -lt [datetime]$root.creationTime) {
    throw ('Receipt hinted PID predates the retained VS Code launcher generation: ' + $ProcessId)
  }

  $parentPid = [int]$processInfo.ParentProcessId

  if ($parentPid -le 0) { throw ('Receipt hinted PID has no usable native parent: ' + $ProcessId) }

  $parent = Get-ProcessEventByPid $parentPid

  if ($null -eq $parent) {
    $parent = Get-OrAttachOwnedProcess $parentPid (@($VisitedPids) + @($ProcessId))
  }

  if ($null -eq (Get-LiveRetainedProcessSnapshot $parent)) {
    throw ('Required native parent was not independently retained alive for PID ' + $ProcessId)
  }

  $record = Get-AttachedChildRecord $parent $processInfo ([datetime]$parent.creationTime)

  if ($null -eq $record) {
    throw ('Required receipt-hinted process could not be attached while alive: ' + $ProcessId)
  }

  $ownedProcessIds[[string]$ProcessId] = $true

  $processEvents.Add($record)

  return $record
}

function Read-AvailableOwnerReceipt([string]$Role) {
  $path = Join-Path $coverageOutput ($Role + '-start.json')

  if (-not (Test-Path -LiteralPath $path)) { return $null }

  try {
    $ownerReceiptText = Get-Content -LiteralPath $path -Raw
    $receipt = $ownerReceiptText | ConvertFrom-Json -ErrorAction Stop
  } catch {
    $script:ownerReceiptParseFailures++
    return $null
  }

  $startedAt = [DateTimeOffset]::MinValue
  $startedAtValid = [DateTimeOffset]::TryParse([string]$receipt.startedAt, [ref]$startedAt)

  $ownerReceiptInvalidField = $null
  if ($receipt.format -ne 'hesperia-editor-owner-start') {
    $ownerReceiptInvalidField = 'format'
  } elseif ($receipt.version -ne 1) {
    $ownerReceiptInvalidField = 'version'
  } elseif ($receipt.runId -ne $ownerReceiptConfig.runId) {
    $ownerReceiptInvalidField = 'run-id'
  } elseif ($receipt.populationFingerprint -ne $ownerReceiptConfig.populationFingerprint) {
    $ownerReceiptInvalidField = 'population-fingerprint'
  } elseif ($receipt.role -ne $Role) {
    $ownerReceiptInvalidField = 'role'
  } elseif ($receipt.ownerId -ne ('vscode-' + $Role + '-' + $ownerReceiptConfig.runId)) {
    $ownerReceiptInvalidField = 'owner-id'
  } elseif ($receipt.pid -isnot [int]) {
    $ownerReceiptInvalidField = 'pid-type'
  } elseif ($receipt.pid -le 0) {
    $ownerReceiptInvalidField = 'pid-positive'
  } elseif ($receipt.ppid -isnot [int]) {
    $ownerReceiptInvalidField = 'ppid-type'
  } elseif ($receipt.ppid -le 0) {
    $ownerReceiptInvalidField = 'ppid-positive'
  } elseif ([string]::IsNullOrWhiteSpace([string]$receipt.execPath)) {
    $ownerReceiptInvalidField = 'exec-path-nonempty'
  } elseif ($receipt.argv -isnot [array]) {
    $ownerReceiptInvalidField = 'argv-type'
  } elseif ($receipt.argv.Count -eq 0) {
    $ownerReceiptInvalidField = 'argv-not-empty'
  } elseif (-not $startedAtValid) {
    $ownerReceiptInvalidField = 'started-at-parse'
  } elseif ([string]$receipt.startedAt -notmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$') {
    $ownerReceiptInvalidField = 'started-at-format'
  }

  if ($null -ne $ownerReceiptInvalidField) {
    try {
      $ownerReceiptHasher = [System.Security.Cryptography.SHA256]::Create()

      try {
        $receiptHash = $null
        if ($null -ne $ownerReceiptText) {
          $receiptHash = [BitConverter]::ToString($ownerReceiptHasher.ComputeHash([System.Text.Encoding]::UTF8.GetBytes([string]$ownerReceiptText))).Replace('-', '').ToLowerInvariant()
        }
        $configHash = $null
        if ($null -ne $ownerReceiptConfigText) {
          $configHash = [BitConverter]::ToString($ownerReceiptHasher.ComputeHash([System.Text.Encoding]::UTF8.GetBytes([string]$ownerReceiptConfigText))).Replace('-', '').ToLowerInvariant()
        }

        $ownerReceiptDiagnostic = [ordered]@{
          role = $Role
          failedField = $ownerReceiptInvalidField
          powerShellVersion = $PSVersionTable.PSVersion.ToString()
          interpreter = [System.Diagnostics.Process]::GetCurrentProcess().MainModule.FileName
          receiptPath = $path
          configPath = $ownerReceiptConfigPath
          receiptDecodedTextSha256 = $receiptHash
          configDecodedTextSha256 = $configHash
        }

        [Console]::Error.WriteLine('Owner receipt rejected: ' + ($ownerReceiptDiagnostic | ConvertTo-Json -Compress))
      } finally {
        $ownerReceiptHasher.Dispose()
      }
    } catch {}

    throw ('Current-run ' + $Role + ' start receipt has an invalid owner identity or schema.')
  }

  return $receipt
}

function Test-NativeHostCandidate([object]$Record) {
  $expectedUserData = Join-Path $testRoot 'user-data'
  $userDataPattern = '(?i)--user-data-dir(?:=|\s+)\"?' + [regex]::Escape($expectedUserData)

  if (
    [string]::Compare([string]$Record.executablePath, [string]$CodePath, $true) -ne 0 -or
    [string]$Record.commandLine -notmatch $userDataPattern -or
    [string]$Record.commandLine -notmatch '(?i)--type=utility' -or
    [string]$Record.commandLine -notmatch '(?i)--utility-sub-type=node\.mojom\.NodeService'
  ) {
    throw ('Native Extension Host ancestry does not match this isolated VS Code NodeService process: ' + $Record.pid)
  }
}

function Test-OwnerNativeCandidate([object]$Owner, [object]$Record) {
  if (
    [int]$Record.pid -ne [int]$Owner.pid -or
    [int]$Record.parentPid -ne [int]$Owner.ppid -or
    [string]::Compare([string]$Record.executablePath, [string]$Owner.execPath, $true) -ne 0
  ) {
    throw ('Native process identity does not match the process-owned ' + $Owner.role + ' receipt.')
  }

  $ownerStartedAt = [DateTimeOffset]::Parse([string]$Owner.startedAt).UtcDateTime
  $nativeCreatedAt = [datetime]$Record.creationTime

  if ($ownerStartedAt -lt $nativeCreatedAt.AddTicks(-$creationTimeToleranceTicks)) {
    throw ('Process-owned ' + $Owner.role + ' start precedes its native process creation.')
  }

  if ($Owner.role -eq 'extension-host') {
    Test-NativeHostCandidate $Record
  } else {
    $cliPath = [System.IO.Path]::GetFullPath((Join-Path $packageRoot 'packages\language-server\dist\cli.js'))
    $nativeCommand = ([string]$Record.commandLine).Replace('/', '\')

    if ($nativeCommand.IndexOf($cliPath.Replace('/', '\'), [StringComparison]::OrdinalIgnoreCase) -lt 0) {
      throw 'Native Bun process command line does not identify the original compiled language-server CLI.'
    }

    $hostRecord = Get-ProcessEventByPid ([int]$Owner.ppid)

    if ($null -eq $hostRecord) { throw 'Native language-server parent is missing from the retained owner ancestry.' }

    Test-NativeHostCandidate $hostRecord
  }
}

function Receive-OwnerStartCandidates {
  foreach ($role in @('language-server', 'extension-host')) {
    $receiptObservedAt = [DateTime]::UtcNow
    $owner = Read-AvailableOwnerReceipt $role

    if ($null -eq $owner) { continue }

    try {
      $record = Get-OrAttachOwnedProcess ([int]$owner.pid) @()

      Test-OwnerNativeCandidate $owner $record
    } catch {
      $ownerAdmissionFailures.Add([pscustomobject]@{
        role = $role
        pid = [int]$owner.pid
        parentPid = [int]$owner.ppid
        receiptStartedAt = [string]$owner.startedAt
        receiptObservedAt = $receiptObservedAt.ToString('o')
        error = $_.Exception.Message
      })

      throw
    }

    if ($ownerAdmissionKeys.ContainsKey($role) -and [int]$ownerAdmissionKeys[$role] -ne [int]$owner.pid) {
      throw ('Current-run ' + $role + ' receipt changed its owner PID.')
    }

    if (-not $ownerAdmissionKeys.ContainsKey($role)) {
      $ownerAdmissionKeys[$role] = [int]$owner.pid

      $ownerAdmissionDiagnostics.Add([pscustomobject]@{
        role = $role
        pid = [int]$owner.pid
        parentPid = [int]$owner.ppid
        receiptStartedAt = [string]$owner.startedAt
        receiptObservedAt = $receiptObservedAt.ToString('o')
        nativeAttachedAt = [string]$record.attachedAt
        receiptToObservationMilliseconds = [Math]::Round(($receiptObservedAt - [DateTimeOffset]::Parse([string]$owner.startedAt).UtcDateTime).TotalMilliseconds, 3)
        observationToAttachmentMilliseconds = [Math]::Round(([DateTime]::Parse([string]$record.attachedAt).ToUniversalTime() - $receiptObservedAt).TotalMilliseconds, 3)
      })
    }
  }
}

function Try-WriteNativeOwnerAdmission {
  $destination = Join-Path $coverageOutput 'owner-native-admission.json'

  if (Test-Path -LiteralPath $destination) { return }

  if (-not $ownerAdmissionKeys.ContainsKey('extension-host') -or -not $ownerAdmissionKeys.ContainsKey('language-server')) { return }

  $hostOwner = Read-AvailableOwnerReceipt 'extension-host'
  $serverOwner = Read-AvailableOwnerReceipt 'language-server'
  $hostRecord = Get-ProcessEventByPid ([int]$ownerAdmissionKeys['extension-host'])
  $serverRecord = Get-ProcessEventByPid ([int]$ownerAdmissionKeys['language-server'])

  if ($null -eq $hostOwner -or $null -eq $serverOwner -or $null -eq $hostRecord -or $null -eq $serverRecord) { return }

  Test-OwnerNativeCandidate $hostOwner $hostRecord

  Test-OwnerNativeCandidate $serverOwner $serverRecord

  if (-not (Test-RetainedHandleGeneration $hostRecord) -or -not (Test-RetainedHandleGeneration $serverRecord)) {
    throw 'Required native owners exited before their live admission acknowledgement.'
  }

  $admission = [pscustomobject]@{
    format = 'hesperia-editor-native-owner-admission'
    version = 1
    runId = $ownerReceiptConfig.runId
    populationFingerprint = $ownerReceiptConfig.populationFingerprint
    extensionHostPid = $hostRecord.pid
    languageServerPid = $serverRecord.pid
    languageServerParentPid = $serverRecord.parentPid
    admittedAt = [DateTime]::UtcNow.ToString('o')
  }

  [System.IO.File]::WriteAllText($destination, ($admission | ConvertTo-Json -Compress), [System.Text.UTF8Encoding]::new($false))
}

function Receive-ProcessStarts([switch]$IncludeUnrelated, [switch]$ForceTreeSweep) {
  $script:observerReceiveCalls++

  if ($IncludeUnrelated) {
    try { Receive-OwnerStartCandidates } catch { Write-Output ('Owner receipt attachment during cleanup: ' + $_.Exception.Message) }
  } else {
    Receive-OwnerStartCandidates
  }

  Observe-RetainedProcessExits

  if (-not $IncludeUnrelated) { Try-WriteNativeOwnerAdmission }

  if (-not $IncludeUnrelated -and $verificationControl) { Try-RunOwnerKillControl }

  Try-WriteLanguageServerExitAcknowledgement

  $requiredOwnerKeys = @(
    'language-server'
    'extension-host'
  )

  if (-not $IncludeUnrelated -and @($requiredOwnerKeys | Where-Object { -not $ownerAdmissionKeys.ContainsKey($_) }).Count -gt 0) {
    $script:treeSweepsDeferredUntilOwners++
    return
  }

  $launcher = Get-ProcessEventByPid $codeLaunchPid

  if (-not $IncludeUnrelated -and ($null -eq $launcher -or -not $launcher.exitObserved)) {
    $script:treeSweepsDeferredUntilLauncherExit++
    return
  }

  if (-not $IncludeUnrelated -and $treeSweepPerformedAfterLauncherExit) {
    return
  }

  if (-not $IncludeUnrelated) { $script:treeSweepPerformedAfterLauncherExit = $true }

  $now = [DateTime]::UtcNow

  if (-not $ForceTreeSweep -and $now -lt $script:nextTreeSweepAt) { return }

  $sweepStartedAt = $now
  $script:nextTreeSweepAt = $now.AddMilliseconds($script:treeSweepIntervalMilliseconds)
  $beforeCount = $processEvents.Count
  $parents = @($processEvents)
  $snapshotsByPid = $null

  if ($ForceTreeSweep) {
    $liveParents = [System.Collections.Generic.List[object]]::new()

    foreach ($parent in $parents) {
      if (-not $parent.attached -or $null -eq $parent.processHandle) { continue }

      if ([HesperiaNativeProcess]::HasExited($parent.nativeHandle)) { continue }

      if (-not (Test-RetainedHandleGeneration $parent)) {
        if ([HesperiaNativeProcess]::HasExited($parent.nativeHandle)) { continue }

        throw ('Live parent kernel creation identity changed before tree observation: ' + $parent.pid)
      }

      $liveParents.Add($parent)
    }

    $parents = @($liveParents)
    $snapshotsByPid = @{}

    if ($parents.Count -gt 0) {
      foreach ($snapshot in @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop)) {
        $snapshotId = [string][int]$snapshot.ProcessId

        if ($snapshotsByPid.ContainsKey($snapshotId)) {
          throw ('Native process snapshot contains duplicate PID: ' + $snapshotId)
        }

        $snapshotsByPid[$snapshotId] = $snapshot
      }
    }
  }

  foreach ($parent in $parents) {
    if ($null -eq (Get-LiveRetainedProcessSnapshot $parent $snapshotsByPid)) { continue }

    $children = if ($null -ne $snapshotsByPid) {
      @($snapshotsByPid.Values | Where-Object { [int]$_.ParentProcessId -eq [int]$parent.pid })
    } else {
      Get-CimInstance -ClassName Win32_Process -Filter "ParentProcessId = $($parent.pid)" -ErrorAction Stop
    }

    if ($null -eq (Get-LiveRetainedProcessSnapshot $parent $snapshotsByPid)) { continue }

    $parentCreationTime = [datetime]$parent.creationTime

    foreach ($processInfo in @($children)) {
      if ([int]$processInfo.ParentProcessId -ne [int]$parent.pid) { continue }

      $processId = [int]$processInfo.ProcessId
      $snapshotCreationTime = ([datetime]$processInfo.CreationDate).ToUniversalTime()

      if ($snapshotCreationTime.AddTicks($script:creationTimeToleranceTicks) -lt $parentCreationTime) { continue }

      if ($ownedProcessIds.ContainsKey([string]$processId)) {
        $existing = @($processEvents | Where-Object { $_.pid -eq $processId })

        if (
          $existing.Count -ne 1 -or
          [string]::IsNullOrWhiteSpace($existing[0].creationTime) -or
          -not (Test-SameNativeCreationTime $snapshotCreationTime ([datetime]$existing[0].creationTime))
        ) {
          throw ('Owned process ID was reused during the editor run: ' + $processId)
        }

        continue
      }

      if ($null -eq (Get-LiveRetainedProcessSnapshot $parent $snapshotsByPid)) { continue }

      $record = Get-AttachedChildRecord $parent $processInfo $parentCreationTime $snapshotsByPid

      if ($null -eq $record) { continue }

      $ownedProcessIds[[string]$processId] = $true

      $processEvents.Add($record)
    }
  }

  $sweepFinishedAt = [DateTime]::UtcNow

  $treeSweepDiagnostics.Add([pscustomobject]@{
    startedAt = $sweepStartedAt.ToString('o')
    finishedAt = $sweepFinishedAt.ToString('o')
    durationMilliseconds = [Math]::Round(($sweepFinishedAt - $sweepStartedAt).TotalMilliseconds, 3)
    parentCount = $processEvents.Count
    newlyAttachedCount = $processEvents.Count - $beforeCount
  })
}

function Receive-OwnedProcessTree {
  for ($sweep = 0; $sweep -lt 16; $sweep++) {
    $beforeCount = $processEvents.Count

    Receive-ProcessStarts -IncludeUnrelated -ForceTreeSweep

    if ($processEvents.Count -eq $beforeCount) { return }
  }

  throw 'Owned process discovery did not reach a stable tree before termination.'
}

function Observe-RetainedProcessExits {
  foreach ($record in @($processEvents)) {
    if (-not $record.attached -or $null -eq $record.processHandle) { continue }

    try {
      if ([HesperiaNativeProcess]::HasExited($record.nativeHandle) -and -not $record.exitObserved) {
        if (-not (Test-SameNativeCreationTime ([HesperiaNativeProcess]::CreationTime($record.nativeHandle)) ([datetime]$record.creationTime))) {
          throw 'Retained kernel process creation identity changed.'
        }

        $record.exitCode = [HesperiaNativeProcess]::ExitCode($record.nativeHandle)
        $record.processExitTime = [HesperiaNativeProcess]::ExitTime($record.nativeHandle).ToString('o')
        $record.exitObservedAt = [DateTime]::UtcNow.ToString('o')
        $record.exitObserved = $true
      }
    } catch {
      throw ('Could not observe owned process exit for PID ' + $record.pid + ': ' + $_.Exception.Message)
    }
  }
}

function Try-ReadCoverageJson([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return $null }

  try { return Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json -ErrorAction Stop } catch { return $null }
}

function Try-RunOwnerKillControl {
  $ready = Try-ReadCoverageJson (Join-Path $coverageOutput 'owner-kill-ready.json')

  if ($null -eq $ready) { return }

  $expectedReadyKeys = @('format', 'version', 'runId', 'populationFingerprint', 'mode', 'extensionHostPid', 'assertionsCompletedAt')
  $assertionsCompletedAt = [DateTimeOffset]::MinValue

  if (
    @($ready.PSObject.Properties.Name).Count -ne $expectedReadyKeys.Count -or
    @($ready.PSObject.Properties.Name | Where-Object { $_ -notin $expectedReadyKeys }).Count -gt 0 -or
    $ready.format -ne 'hesperia-editor-owner-kill-ready' -or $ready.version -ne 1 -or
    $ready.runId -ne $ownerReceiptConfig.runId -or
    $ready.populationFingerprint -ne $ownerReceiptConfig.populationFingerprint -or
    $ready.mode -ne $verificationControl -or
    $ready.extensionHostPid -isnot [int] -or $ready.extensionHostPid -le 0 -or
    -not [DateTimeOffset]::TryParse([string]$ready.assertionsCompletedAt, [ref]$assertionsCompletedAt) -or
    $assertionsCompletedAt.UtcDateTime -gt [DateTime]::UtcNow
  ) { throw 'Private owner kill barrier has an invalid current-run identity.' }

  if (-not $ownerAdmissionKeys.ContainsKey('extension-host') -or -not $ownerAdmissionKeys.ContainsKey('language-server')) {
    return
  }

  $report = Get-Content -LiteralPath (Join-Path $testRoot 'editor-result.json') -Raw | ConvertFrom-Json

  if (-not $report.passed -or @($report.checks).Count -ne 19) {
    throw 'Private owner kill control requires the genuine original nineteen-check report.'
  }

  Copy-Item -LiteralPath (Join-Path $testRoot 'editor-result.json') -Destination (Join-Path $coverageOutput 'editor-result.json')

  Receive-OwnedProcessTree

  $hostRecord = Get-ProcessEventByPid ([int]$ownerAdmissionKeys['extension-host'])
  $serverRecord = Get-ProcessEventByPid ([int]$ownerAdmissionKeys['language-server'])
  $launcher = Get-ProcessEventByPid $codeLaunchPid

  if ([int]$ready.extensionHostPid -ne [int]$hostRecord.pid -or [int]$serverRecord.parentPid -ne [int]$hostRecord.pid) {
    throw 'Private owner kill barrier does not match the admitted native owner chain.'
  }

  $role = if ($verificationControl -eq 'kill-extension-host') { 'extension-host' } else { 'language-server' }
  $target = if ($role -eq 'extension-host') { $hostRecord } else { $serverRecord }
  $owner = Read-AvailableOwnerReceipt $role

  if ($null -eq $owner) { throw 'Private owner kill control lost the actual owner start receipt.' }

  Test-OwnerNativeCandidate $owner $target

  $ancestry = [System.Collections.Generic.List[object]]::new()
  $cursor = $target

  while ($null -ne $cursor) {
    if ($null -eq (Get-LiveRetainedProcessSnapshot $cursor)) {
      throw 'Private owner kill control could not verify the retained live native ancestry.'
    }

    $ancestry.Add([pscustomobject]@{
      pid = $cursor.pid
      parentPid = $cursor.parentPid
      executablePath = $cursor.executablePath
      commandLine = $cursor.commandLine
      creationTime = $cursor.creationTime
      verifiedAliveAt = [DateTime]::UtcNow.ToString('o')
    })

    if ([int]$cursor.pid -eq $codeLaunchPid) { break }

    $cursor = Get-ProcessEventByPid ([int]$cursor.parentPid)
  }

  if ($ancestry.Count -lt 2 -or [int]$ancestry[$ancestry.Count - 1].pid -ne $codeLaunchPid) {
    throw 'Private owner kill control did not reach the retained isolated GUI launcher.'
  }

  if (-not (Test-RetainedHandleGeneration $target)) { throw 'Private kill target generation is no longer alive.' }

  $terminatedAt = [DateTime]::UtcNow.ToString('o')

  $target.processHandle.Kill()

  $target.processHandle.WaitForExit(5000) | Out-Null

  Observe-RetainedProcessExits

  if (-not $target.exitObserved -or $target.exitCode -eq 0) {
    throw 'Private owner termination did not produce an actual nonzero retained kernel exit.'
  }

  $control = [pscustomobject]@{
    format = 'hesperia-editor-native-owner-kill-control'
    version = 1
    runId = $ownerReceiptConfig.runId
    populationFingerprint = $ownerReceiptConfig.populationFingerprint
    mode = $verificationControl
    role = $role
    pid = $target.pid
    parentPid = $target.parentPid
    executablePath = $target.executablePath
    commandLine = $target.commandLine
    creationTime = $target.creationTime
    attachedAt = $target.attachedAt
    assertionsCompletedAt = $ready.assertionsCompletedAt
    terminatedAt = $terminatedAt
    processExitTime = $target.processExitTime
    exitObservedAt = $target.exitObservedAt
    exitCode = $target.exitCode
    ancestry = @($ancestry)
  }

  [System.IO.File]::WriteAllText((Join-Path $coverageOutput 'owner-kill-control.json'), ($control | ConvertTo-Json -Depth 6 -Compress), [System.Text.UTF8Encoding]::new($false))

  throw ('Private native owner kill control terminated ' + $role + ' PID ' + $target.pid)
}

function Try-WriteLanguageServerExitAcknowledgement {
  if ($nativeLanguageServerAckWritten) { return }

  $lifecyclePath = Join-Path $coverageOutput 'extension-host-deactivate-start.json'
  $lifecycle = Try-ReadCoverageJson $lifecyclePath

  if ($null -eq $lifecycle) { return }

  if (
    $lifecycle.format -ne 'hesperia-editor-deactivate-start' -or
    $lifecycle.version -ne 1 -or
    $lifecycle.runId -ne $ownerReceiptConfig.runId -or
    $lifecycle.populationFingerprint -ne $ownerReceiptConfig.populationFingerprint -or
    $lifecycle.extensionHostOwnerId -ne ('vscode-extension-host-' + $ownerReceiptConfig.runId) -or
    $lifecycle.extensionHostPid -le 0
  ) {
    throw 'Extension Host deactivation signal does not belong to the current capture run.'
  }

  $hostRecord = Get-ProcessEventByPid ([int]$lifecycle.extensionHostPid)
  $launcher = Get-ProcessEventByPid $codeLaunchPid
  $serverStart = Try-ReadCoverageJson (Join-Path $coverageOutput 'language-server-start.json')
  $serverExit = Try-ReadCoverageJson (Join-Path $coverageOutput 'language-server-exit.json')
  $serverRawPresent = Test-Path -LiteralPath (Join-Path $coverageOutput 'language-server-coverage.json')
  $server = if ($null -ne $serverStart) { Get-ProcessEventByPid ([int]$serverStart.pid) } else { $null }

  if (
    $null -eq $hostRecord -or $null -eq $launcher -or $null -eq $server -or
    $null -eq $serverStart -or $null -eq $serverExit -or -not $serverRawPresent -or
    -not $server.exitObserved -or [string]::IsNullOrWhiteSpace([string]$server.processExitTime)
  ) { return }

  if (
    $serverStart.format -ne 'hesperia-editor-owner-start' -or
    $serverStart.version -ne 1 -or
    $serverStart.runId -ne $ownerReceiptConfig.runId -or
    $serverStart.populationFingerprint -ne $ownerReceiptConfig.populationFingerprint -or
    $serverStart.ownerId -ne ('vscode-language-server-' + $ownerReceiptConfig.runId) -or
    $serverStart.role -ne 'language-server' -or
    [int]$serverStart.pid -ne [int]$server.pid -or
    [int]$serverStart.ppid -ne [int]$hostRecord.pid -or
    [string]::Compare([string]$serverStart.execPath, [string]$server.executablePath, $true) -ne 0 -or
    [int]$server.parentPid -ne [int]$hostRecord.pid -or
    $serverExit.format -ne 'hesperia-editor-owner-exit' -or
    $serverExit.version -ne 1 -or
    $serverExit.runId -ne $ownerReceiptConfig.runId -or
    $serverExit.populationFingerprint -ne $ownerReceiptConfig.populationFingerprint -or
    $serverExit.ownerId -ne $serverStart.ownerId -or
    [int]$serverExit.pid -ne [int]$server.pid -or
    [int]$serverExit.ppid -ne [int]$hostRecord.pid -or
    $serverExit.exitCode -ne [int]$server.exitCode
  ) {
    $script:nativeLanguageServerAckErrors.Add('Language-server process-owned start/exit receipts disagree with the retained kernel process.')

    return
  }

  if (-not (Test-RetainedHandleGeneration $hostRecord) -or -not (Test-RetainedHandleGeneration $launcher)) {
    $script:nativeLanguageServerAckErrors.Add('Host or isolated VS Code launcher was no longer alive when language-server exit was observed.')

    return
  }

  $acknowledgedAt = [DateTime]::UtcNow.ToString('o')
  $ack = [pscustomobject]@{
    format = 'hesperia-editor-native-language-server-exit-ack'
    version = 1
    runId = $ownerReceiptConfig.runId
    populationFingerprint = $ownerReceiptConfig.populationFingerprint
    languageServerOwnerId = $serverStart.ownerId
    languageServerPid = [int]$server.pid
    languageServerParentPid = [int]$server.parentPid
    languageServerExecutablePath = [string]$server.executablePath
    languageServerCommandLine = [string]$server.commandLine
    languageServerCreationTime = [string]$server.creationTime
    languageServerProcessExitTime = [string]$server.processExitTime
    languageServerExitObservedAt = [string]$server.exitObservedAt
    languageServerExitCode = [int]$server.exitCode
    extensionHostPid = [int]$hostRecord.pid
    extensionHostExecutablePath = [string]$hostRecord.executablePath
    extensionHostCreationTime = [string]$hostRecord.creationTime
    extensionHostAliveObservedAt = $acknowledgedAt
    codeLaunchPid = [int]$launcher.pid
    codeLaunchExecutablePath = [string]$launcher.executablePath
    codeLaunchCreationTime = [string]$launcher.creationTime
    codeLaunchAliveObservedAt = $acknowledgedAt
    acknowledgedAt = $acknowledgedAt
  }
  $destination = Join-Path $coverageOutput 'language-server-native-exit-ack.json'

  [System.IO.File]::WriteAllText($destination, ($ack | ConvertTo-Json -Compress), [System.Text.UTF8Encoding]::new($false))

  $script:nativeLanguageServerAckWritten = $true
}

function Assert-IsolatedFixtureProcessScopeClear {
  $userDataPath = [System.IO.Path]::GetFullPath((Join-Path $testRoot 'user-data'))
  $extensionsPath = [System.IO.Path]::GetFullPath((Join-Path $testRoot 'extensions'))
  $processScopeMatches = @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop | Where-Object {
    $commandLine = [string]$_.CommandLine
    $commandLine.IndexOf($userDataPath, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or
    $commandLine.IndexOf($extensionsPath, [StringComparison]::OrdinalIgnoreCase) -ge 0
  })
  $script:fixtureProcessScopeEvidence = [pscustomobject]@{
    checkedAt = [DateTime]::UtcNow.ToString('o')
    userDataPath = $userDataPath
    extensionsPath = $extensionsPath
    activeProcessIds = @($processScopeMatches | ForEach-Object { [int]$_.ProcessId })
  }

  if ($processScopeMatches.Count -gt 0) {
    if ($verificationControl) {
      try {
        $diagnostic = [pscustomobject]@{
          format = 'hesperia-editor-fixture-scope-failure'
          version = 1
          runId = $ownerReceiptConfig.runId
          checkedAt = $fixtureProcessScopeEvidence.checkedAt
          processes = @($processScopeMatches | ForEach-Object {
            $commandLine = [string]$_.CommandLine
            $matchedPathRoles = @(
              if ($commandLine.IndexOf($userDataPath, [StringComparison]::OrdinalIgnoreCase) -ge 0) { 'user-data' }
              if ($commandLine.IndexOf($extensionsPath, [StringComparison]::OrdinalIgnoreCase) -ge 0) { 'extensions' }
            )

            [pscustomobject]@{
              pid = [int]$_.ProcessId
              parentPid = [int]$_.ParentProcessId
              creationTime = $(if ($null -ne $_.CreationDate) { ([datetime]$_.CreationDate).ToUniversalTime().ToString('o') })
              processName = [string]$_.Name
              executablePath = $_.ExecutablePath
              matchedPathRoles = $matchedPathRoles
            }
          })
        }

        [System.IO.File]::WriteAllText((Join-Path $coverageOutput 'fixture-process-scope-failure.json'), ($diagnostic | ConvertTo-Json -Depth 4 -Compress), [System.Text.UTF8Encoding]::new($false))
      } catch {
        Write-Output 'Could not write isolated fixture process scope diagnostics.'
      }
    }

    throw ('Isolated VS Code fixture processes remain active after required-owner shutdown: ' + (@($processScopeMatches | ForEach-Object { [int]$_.ProcessId }) -join ', '))
  }
}

function Read-OwnerReceipt([string]$Path) {
  for ($attempt = 0; $attempt -lt 80; $attempt++) {
    if (Test-Path -LiteralPath $Path) {
      try { return Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json -ErrorAction Stop } catch { }
    }

    Start-Sleep -Milliseconds 25
  }

  throw ('Timed out reading process-owned editor receipt: ' + $Path)
}

function Write-NativeObservation([object[]]$Owners) {
  if (-not $coverageEnabled) { return }

  if (-not $nativeLanguageServerAckWritten) {
    throw 'Native language-server exit acknowledgement was not recorded before final process observation.'
  }

  foreach ($owner in $Owners) {
    $matches = @($processEvents | Where-Object { $_.pid -eq [int]$owner.pid })

    if ($matches.Count -ne 1 -or -not $matches[0].attached -or $null -eq $matches[0].processHandle) {
      throw ('Native process observer did not attach while owner was alive: ' + $owner.role)
    }
  }

  $launcherRecords = @($processEvents | Where-Object { $_.pid -eq $codeLaunchPid })

  if ($launcherRecords.Count -ne 1 -or -not $launcherRecords[0].attached) {
    throw 'Native process observer did not retain the owned VS Code launcher handle.'
  }

  $launcher = $launcherRecords[0]
  $deadline = [DateTime]::UtcNow.AddSeconds(15)

  while ([DateTime]::UtcNow -lt $deadline) {
    Receive-ProcessStarts

    $activePids = @()

    foreach ($record in $processEvents) {
      if (-not $record.attached -or $null -eq $record.processHandle) { continue }

      if (-not $record.exitObserved) { $activePids += [int]$record.pid }
    }

    if ($activePids.Count -eq 0) { break }

    Start-Sleep -Milliseconds 20
  }

  foreach ($record in $processEvents) {
    if (-not $record.attached -or $null -eq $record.processHandle) { continue }

    try {
      if (-not [HesperiaNativeProcess]::HasExited($record.nativeHandle)) {
        throw ('Owned VS Code descendant remains active after the shared exit deadline: ' + $record.pid)
      }

      if (-not $record.exitObserved -or [string]::IsNullOrWhiteSpace($record.exitObservedAt)) {
        throw ('Owned process has no valid retained kernel exit observation: ' + $record.pid)
      }
    } catch {
      throw ('Could not observe owned process exit for PID ' + $record.pid + ': ' + $_.Exception.Message)
    }
  }

  Assert-IsolatedFixtureProcessScopeClear

  $publicEvents = @($processEvents | ForEach-Object {
    [pscustomobject]@{
      pid = $_.pid
      parentPid = $_.parentPid
      processName = $_.processName
      executablePath = $_.executablePath
      commandLine = $_.commandLine
      creationTime = $_.creationTime
      attached = $_.attached
      attachedAt = $_.attachedAt
      exitObserved = $_.exitObserved
      exitObservedAt = $_.exitObservedAt
      processExitTime = $_.processExitTime
      exitCode = $_.exitCode
    }
  })
  $observation = [pscustomobject]@{
    format = 'hesperia-editor-native-process-observation'
    version = 1
    runId = (Get-Content -LiteralPath $env:HESPERIA_EDITOR_COVERAGE_CONFIG -Raw | ConvertFrom-Json).runId
    observerStartedAt = $observerStartedAt
    codeLaunchPid = $codeLaunchPid
    observedAt = [DateTime]::UtcNow.ToString('o')
    events = $publicEvents
    observerDiagnostics = [pscustomobject]@{
      receiveCalls = $observerReceiveCalls
      ownerReceiptParseFailures = $ownerReceiptParseFailures
      treeSweepsDeferredUntilOwners = $treeSweepsDeferredUntilOwners
      treeSweepsDeferredUntilLauncherExit = $treeSweepsDeferredUntilLauncherExit
      treeSweepPerformedAfterLauncherExit = $treeSweepPerformedAfterLauncherExit
      testBudgetSeconds = $testBudgetSeconds
      treeSweepIntervalMilliseconds = $treeSweepIntervalMilliseconds
      nativeLanguageServerAckWritten = $nativeLanguageServerAckWritten
      nativeLanguageServerAckErrors = @($nativeLanguageServerAckErrors)
      fixtureProcessScope = $fixtureProcessScopeEvidence
      ownerAdmissions = @($ownerAdmissionDiagnostics)
      ownerAdmissionFailures = @($ownerAdmissionFailures)
      treeSweeps = @($treeSweepDiagnostics)
    }
  }
  $destination = Join-Path $coverageOutput 'native-process-observation.json'

  [System.IO.File]::WriteAllText($destination, ($observation | ConvertTo-Json -Depth 8 -Compress), [System.Text.UTF8Encoding]::new($false))

  $script:nativeObservationWritten = $true
}

function Test-CimProcessAncestry($Child, [int]$AncestorPid, [hashtable]$ByPid) {
  $visited = [System.Collections.Generic.HashSet[int]]::new()
  while ($Child -and $visited.Add([int]$Child.ProcessId)) {
    if ([int]$Child.ProcessId -eq $AncestorPid) { return $true }

    $parent = $ByPid[[int]$Child.ParentProcessId]
    if (-not $parent -or -not $parent.CreationDate -or -not $Child.CreationDate -or
        ([datetime]$parent.CreationDate) -gt ([datetime]$Child.CreationDate)) { return $false }

    $Child = $parent
  }

  return $false
}

if ($nativeOxlintMode) {
  Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class HesperiaOxlintArgv {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CommandLineToArgvW(string value, out int count);
  [DllImport("kernel32.dll")]
  static extern IntPtr LocalFree(IntPtr value);
  public static string[] Parse(string commandLine) {
    int count;
    IntPtr argv = CommandLineToArgvW(commandLine, out count);
    if (argv == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
    try {
      var result = new string[count];
      for (int i = 0; i < count; i++) {
        result[i] = Marshal.PtrToStringUni(Marshal.ReadIntPtr(argv, i * IntPtr.Size));
      }
      return result;
    } finally {
      LocalFree(argv);
    }
  }
}
'@
}

function Get-InstalledOxlintProcess($Launcher, [int]$HostProcessId, [string]$BindingPath, [string]$NodePath) {
  $byPid = @{}
  foreach ($record in Get-CimInstance -ClassName Win32_Process -OperationTimeoutSec 5) {
    $byPid[[int]$record.ProcessId] = $record
  }

  $launchRecord = $byPid[$Launcher.Id]
  $hostRecord = $byPid[$HostProcessId]
  if (-not $hostRecord -and -not $Launcher.HasExited) { return $null }
  if (-not $launchRecord -or -not $hostRecord -or $Launcher.HasExited -or
      -not (Test-SameNativeCreationTime $Launcher.StartTime ([datetime]$launchRecord.CreationDate)) -or
      $HostProcessId -eq $Launcher.Id -or
      $hostRecord.ExecutablePath -ine [System.IO.Path]::GetFullPath($CodePath) -or
      -not (Test-CimProcessAncestry $hostRecord $Launcher.Id $byPid)) {
    throw 'The Oxlint observation request does not belong to the isolated Code Extension Host.'
  }

  $bin = Join-Path $testRoot 'node_modules\oxlint\bin\oxlint'
  $cli = Join-Path $testRoot 'node_modules\oxlint\dist\cli.js'
  $selected = $null
  try {
    foreach ($record in $byPid.Values) {
      if ($record.ExecutablePath -ine $NodePath -or [string]::IsNullOrWhiteSpace($record.CommandLine) -or
          -not (Test-CimProcessAncestry $record $HostProcessId $byPid)) { continue }

      $argv = [HesperiaOxlintArgv]::Parse([string]$record.CommandLine)
      if ($argv -cnotcontains '--lsp' -or ($argv -notcontains $bin -and $argv -notcontains $cli)) { continue }

      $candidate = Get-Process -Id ([int]$record.ProcessId) -ErrorAction SilentlyContinue
      if (-not $candidate) { continue }

      try {
        $null = $candidate.Handle
        if ($candidate.HasExited -or -not (Test-SameNativeCreationTime $candidate.StartTime ([datetime]$record.CreationDate))) { continue }

        $bindings = @($candidate.Modules | Where-Object { $_.FileName -ieq $BindingPath })
        if ($bindings.Count -eq 0) { continue }
        if ($candidate.HasExited -or $bindings.Count -ne 1 -or $selected) {
          throw 'The project-local native binding did not belong to one live Oxlint LSP process.'
        }

        $selected = [pscustomobject]@{
          process = $candidate
          evidence = [ordered]@{
            hostPid = $HostProcessId
            linterPid = $candidate.Id
            creationTime = $candidate.StartTime.ToUniversalTime().ToString('o')
            executablePath = [string]$record.ExecutablePath
            argv = $argv
            bindingPath = [string]$bindings[0].FileName
            bindingSha256 = Get-FileSha256 -Path $bindings[0].FileName
          }
        }
        $candidate = $null
      } finally {
        if ($candidate) { $candidate.Dispose() }
      }
    }

    if (-not $selected) { return $null }
    if ($selected.process.HasExited -or
        $selected.evidence.bindingSha256 -ne '7ec17c313adb49e22e3a3cf573a5fb4c3dc08192da7618e65d280ee9422685e4') {
      throw 'No live descendant Oxlint process mapped the pinned project-local binding.'
    }

    return $selected
  } catch {
    if ($selected) { $selected.process.Dispose() }
    throw
  }
}

$passed = $false
$testProcess = $null
$nativeOxlintProcess = $null

try {
  if ($coverageEnabled) {
    if (-not (Test-Path -LiteralPath $coverageOutput)) { throw 'Editor coverage output directory is missing.' }
  }

  New-Item -ItemType Directory -Path (Join-Path $testRoot 'src') | Out-Null

  if ($installedMode) {
    $candidateProject = [System.IO.Path]::GetFullPath($InstalledProjectPath)
    $candidateModules = Join-Path $candidateProject 'node_modules'

    if (-not (Test-Path -LiteralPath (Join-Path $candidateProject 'package.json')) -or -not (Test-Path -LiteralPath $candidateModules)) { throw 'Installed candidate project requires package.json and node_modules.' }

    $linkedEntries = @(Get-Item -LiteralPath $candidateModules; Get-ChildItem -LiteralPath $candidateModules -Recurse -Force) | Where-Object { $_.Attributes -band [System.IO.FileAttributes]::ReparsePoint }

    if ($linkedEntries) { throw ('Installed candidate must contain real npm package files, without links: ' + $linkedEntries[0].FullName) }

    Copy-Item -LiteralPath $candidateModules -Destination (Join-Path $testRoot 'node_modules') -Recurse

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [System.IO.Compression.ZipFile]::OpenRead([System.IO.Path]::GetFullPath($VsixPath))

    try {
      $entry = $archive.GetEntry('extension/package.json')

      if ($null -eq $entry) { throw 'VSIX has no extension/package.json.' }

      $reader = [System.IO.StreamReader]::new($entry.Open())

      try { $vsixPackage = $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
    } finally { $archive.Dispose() }

    if ($vsixPackage.publisher -ne 'hesperia' -or $vsixPackage.name -ne 'hesperia-vscode' -or [string]::IsNullOrWhiteSpace($vsixPackage.version)) { throw 'VSIX identity is not hesperia.hesperia-vscode with a version.' }

    $extensionsDirectory = Join-Path $testRoot 'extensions'
    $codeRoot = [System.IO.Path]::GetFullPath((Split-Path -Parent $CodePath))
    $cliPath = Join-Path $codeRoot 'resources\app\out\cli.js'

    if (-not (Test-Path -LiteralPath $cliPath -PathType Leaf)) {
      $commandPath = Join-Path $codeRoot 'bin\code.cmd'

      if (-not (Test-Path -LiteralPath $commandPath -PathType Leaf)) { throw ('VS Code CLI launcher is missing: ' + $commandPath) }

      $commandSource = Get-Content -LiteralPath $commandPath -Raw
      $cliCommand = [regex]::Match($commandSource, '(?im)^"%~dp0(?<executable>[^"\r\n]+\.exe)"\s+"%~dp0(?<cli>[^"\r\n]+\\resources\\app\\out\\cli\.js)"\s+%\*\s*$')

      if (-not $cliCommand.Success) { throw 'VS Code CLI launcher has no recognized package-owned entry point.' }

      $commandRoot = Split-Path -Parent $commandPath
      $commandExecutable = [System.IO.Path]::GetFullPath((Join-Path $commandRoot $cliCommand.Groups['executable'].Value))
      $cliPath = [System.IO.Path]::GetFullPath((Join-Path $commandRoot $cliCommand.Groups['cli'].Value))

      if (
        -not $commandExecutable.Equals([System.IO.Path]::GetFullPath($CodePath), [StringComparison]::OrdinalIgnoreCase) -or
        -not $cliPath.StartsWith(($codeRoot.TrimEnd('\') + '\'), [StringComparison]::OrdinalIgnoreCase)
      ) { throw 'VS Code CLI launcher entry point does not belong to the selected installation.' }
    }

    if (-not (Test-Path -LiteralPath $cliPath -PathType Leaf)) { throw ('VS Code CLI entry point is missing: ' + $cliPath) }

    $installArguments = @(
      ('"' + $cliPath + '"'),
      ('--install-extension="' + [System.IO.Path]::GetFullPath($VsixPath) + '"'), '--force',
      ('--user-data-dir="' + (Join-Path $testRoot 'user-data') + '"'),
      ('--extensions-dir="' + $extensionsDirectory + '"')
    )
    $previousElectronRunAsNode = $env:ELECTRON_RUN_AS_NODE

    try {
      $env:ELECTRON_RUN_AS_NODE = '1'
      $installer = Start-Process -FilePath $CodePath -ArgumentList $installArguments -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $testRoot 'install.stdout.log') -RedirectStandardError (Join-Path $testRoot 'install.stderr.log')
      $null = $installer.Handle
    } finally { $env:ELECTRON_RUN_AS_NODE = $previousElectronRunAsNode }

    if (-not $installer.WaitForExit(60000)) {
      $installer.Kill()

      throw 'VSIX installation exceeded 60 seconds.'
    }

    if ($installer.ExitCode -ne 0) { throw ('VSIX installation failed with exit code ' + $installer.ExitCode + '; logs: ' + $testRoot) }

    $installedExtensions = @(Get-ChildItem -LiteralPath $extensionsDirectory -Directory | Where-Object {
      $manifestPath = Join-Path $_.FullName 'package.json'

      if (Test-Path -LiteralPath $manifestPath) {
        $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
        $manifest.publisher -eq $vsixPackage.publisher -and $manifest.name -eq $vsixPackage.name -and $manifest.version -eq $vsixPackage.version
      }
    })

    if ($installedExtensions.Count -ne 1) { throw 'The exact VSIX identity/version was not installed once in the isolated extensions directory.' }

    $nativeEslintInstalled = $null
    $nativeEslintVsixHash = $null

    if ($nativeEslintMode) {
      $nativeEslintArchivePath = [System.IO.Path]::GetFullPath($NativeEslintVsixPath)
      $nativeEslintVsixHash = Get-FileSha256 -Path $nativeEslintArchivePath

      if ($nativeEslintVsixHash -ne 'ca708f1739dee184b858d8d04a61a4cbe7b621a13748bc63e859232b22cf700b') {
        throw 'The cold native case requires the pinned Marketplace ESLint 3.0.34 VSIX.'
      }

      Add-Type -AssemblyName System.IO.Compression.FileSystem
      $nativeEslintArchive = [System.IO.Compression.ZipFile]::OpenRead($nativeEslintArchivePath)

      try {
        $nativeManifestEntry = $nativeEslintArchive.GetEntry('extension/package.json')

        if ($null -eq $nativeManifestEntry) { throw 'The native ESLint VSIX has no extension/package.json.' }

        $nativeManifestReader = [System.IO.StreamReader]::new($nativeManifestEntry.Open())

        try { $nativeEslintPackage = $nativeManifestReader.ReadToEnd() | ConvertFrom-Json } finally { $nativeManifestReader.Dispose() }

        if ($nativeEslintPackage.publisher -ne 'dbaeumer' -or $nativeEslintPackage.name -ne 'vscode-eslint' -or $nativeEslintPackage.version -ne '3.0.34') {
          throw 'The native ESLint VSIX identity does not match dbaeumer.vscode-eslint@3.0.34.'
        }

        $nativeEslintMembers = @{
          'extension/client/out/extension.js' = 'f469d381f799033c679a59513165916ba051c17a4db6052d76c093be39a0710b'
          'extension/server/out/eslintServer.js' = 'baf39a57d3e04d63140a1d606b76042ccca304309846b2b0374c60d1caacbdb2'
        }

        foreach ($member in $nativeEslintMembers.Keys) {
          $entry = $nativeEslintArchive.GetEntry($member)

          if ($null -eq $entry) { throw ('Pinned native ESLint VSIX member is missing: ' + $member) }

          $stream = $entry.Open()
          $hasher = [System.Security.Cryptography.SHA256]::Create()

          try { $memberHash = [BitConverter]::ToString($hasher.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() } finally { $stream.Dispose(); $hasher.Dispose() }

          if ($memberHash -ne $nativeEslintMembers[$member]) { throw ('Pinned native ESLint VSIX member hash changed: ' + $member) }
        }
      } finally { $nativeEslintArchive.Dispose() }

      $nativeEslintInstallStdout = Join-Path $testRoot 'native-eslint.install.stdout.log'
      $nativeEslintInstallStderr = Join-Path $testRoot 'native-eslint.install.stderr.log'
      $nativeEslintInstallArguments = @(
        ('"' + $cliPath + '"'),
        ('--install-extension="' + $nativeEslintArchivePath + '"'), '--force',
        ('--user-data-dir="' + (Join-Path $testRoot 'user-data') + '"'),
        ('--extensions-dir="' + $extensionsDirectory + '"')
      )
      $previousElectronRunAsNode = $env:ELECTRON_RUN_AS_NODE

      try {
        $env:ELECTRON_RUN_AS_NODE = '1'
        $nativeEslintInstaller = Start-Process -FilePath $CodePath -ArgumentList $nativeEslintInstallArguments -WindowStyle Hidden -PassThru -RedirectStandardOutput $nativeEslintInstallStdout -RedirectStandardError $nativeEslintInstallStderr
        $null = $nativeEslintInstaller.Handle
      } finally { $env:ELECTRON_RUN_AS_NODE = $previousElectronRunAsNode }

      if (-not $nativeEslintInstaller.WaitForExit(60000)) {
        $nativeEslintInstaller.Kill()

        throw 'Native ESLint VSIX installation exceeded 60 seconds.'
      }

      if ($nativeEslintInstaller.ExitCode -ne 0) { throw ('Native ESLint VSIX installation failed with exit code ' + $nativeEslintInstaller.ExitCode) }

      $nativeEslintExtensions = @(Get-ChildItem -LiteralPath $extensionsDirectory -Directory | Where-Object {
        $manifestPath = Join-Path $_.FullName 'package.json'

        if (Test-Path -LiteralPath $manifestPath) {
          $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
          $manifest.publisher -eq 'dbaeumer' -and $manifest.name -eq 'vscode-eslint' -and $manifest.version -eq '3.0.34'
        }
      })

      if ($nativeEslintExtensions.Count -ne 1) { throw 'The exact native ESLint extension was not installed once in the isolated extensions directory.' }

      $nativeEslintInstalled = $nativeEslintExtensions[0]

      foreach ($member in $nativeEslintMembers.Keys) {
        $installedMember = Join-Path $nativeEslintInstalled.FullName ($member.Substring('extension/'.Length).Replace('/', '\'))

        if ((Get-FileSha256 -Path $installedMember) -ne $nativeEslintMembers[$member]) {
          throw ('Installed native ESLint member does not match its pinned VSIX bytes: ' + $member)
        }
      }
    }

    if ($nativeOxlintMode) {
      $nativeOxlintArchivePath = [System.IO.Path]::GetFullPath($NativeOxlintVsixPath)
      $nativeOxlintVsixHash = Get-FileSha256 -Path $nativeOxlintArchivePath

      if ($nativeOxlintVsixHash -ne '71ee8da00a2d4c5d6ee6f17387c4a59b383a3c865c8003eb31ce88b07ecc85d0') {
        throw 'The cold native case requires the pinned Marketplace Oxlint 1.64.1 VSIX.'
      }

      Add-Type -AssemblyName System.IO.Compression.FileSystem
      $nativeOxlintArchive = [System.IO.Compression.ZipFile]::OpenRead($nativeOxlintArchivePath)

      try {
        $nativeManifestEntry = $nativeOxlintArchive.GetEntry('extension/package.json')

        if ($null -eq $nativeManifestEntry) { throw 'The native Oxlint VSIX has no extension/package.json.' }

        $nativeManifestReader = [System.IO.StreamReader]::new($nativeManifestEntry.Open())

        try { $nativeOxlintPackage = $nativeManifestReader.ReadToEnd() | ConvertFrom-Json } finally { $nativeManifestReader.Dispose() }

        if ($nativeOxlintPackage.publisher -ne 'oxc' -or $nativeOxlintPackage.name -ne 'oxc-vscode' -or $nativeOxlintPackage.version -ne '1.64.1') {
          throw 'The native Oxlint VSIX identity does not match oxc.oxc-vscode@1.64.1.'
        }

        $nativeOxlintMembers = @{
          'extension/out/main.js' = '5f3c096e099dd7854358b2278bf0dc7bc64d74296cc6812999294fff2a1930ef'
        }

        foreach ($member in $nativeOxlintMembers.Keys) {
          $entry = $nativeOxlintArchive.GetEntry($member)

          if ($null -eq $entry) { throw ('Pinned native Oxlint VSIX member is missing: ' + $member) }

          $stream = $entry.Open()
          $hasher = [System.Security.Cryptography.SHA256]::Create()

          try { $memberHash = [BitConverter]::ToString($hasher.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() } finally { $stream.Dispose(); $hasher.Dispose() }

          if ($memberHash -ne $nativeOxlintMembers[$member]) { throw ('Pinned native Oxlint VSIX member hash changed: ' + $member) }
        }
      } finally { $nativeOxlintArchive.Dispose() }

      $nativeOxlintInstallStdout = Join-Path $testRoot 'native-oxlint.install.stdout.log'
      $nativeOxlintInstallStderr = Join-Path $testRoot 'native-oxlint.install.stderr.log'
      $nativeOxlintInstallArguments = @(
        ('"' + $cliPath + '"'),
        ('--install-extension="' + $nativeOxlintArchivePath + '"'), '--force',
        ('--user-data-dir="' + (Join-Path $testRoot 'user-data') + '"'),
        ('--extensions-dir="' + $extensionsDirectory + '"')
      )
      $previousElectronRunAsNode = $env:ELECTRON_RUN_AS_NODE

      try {
        $env:ELECTRON_RUN_AS_NODE = '1'
        $nativeOxlintInstaller = Start-Process -FilePath $CodePath -ArgumentList $nativeOxlintInstallArguments -WindowStyle Hidden -PassThru -RedirectStandardOutput $nativeOxlintInstallStdout -RedirectStandardError $nativeOxlintInstallStderr
        $null = $nativeOxlintInstaller.Handle
      } finally { $env:ELECTRON_RUN_AS_NODE = $previousElectronRunAsNode }

      if (-not $nativeOxlintInstaller.WaitForExit(60000)) {
        $nativeOxlintInstaller.Kill()

        throw 'Native Oxlint VSIX installation exceeded 60 seconds.'
      }

      if ($nativeOxlintInstaller.ExitCode -ne 0) { throw ('Native Oxlint VSIX installation failed with exit code ' + $nativeOxlintInstaller.ExitCode) }

      $nativeOxlintExtensions = @(Get-ChildItem -LiteralPath $extensionsDirectory -Directory | Where-Object {
        $manifestPath = Join-Path $_.FullName 'package.json'

        if (Test-Path -LiteralPath $manifestPath) {
          $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
          $manifest.publisher -eq 'oxc' -and $manifest.name -eq 'oxc-vscode' -and $manifest.version -eq '1.64.1'
        }
      })

      if ($nativeOxlintExtensions.Count -ne 1) { throw 'The exact native Oxlint extension was not installed once in the isolated extensions directory.' }

      $nativeOxlintInstalled = $nativeOxlintExtensions[0]

      foreach ($member in $nativeOxlintMembers.Keys) {
        $installedMember = Join-Path $nativeOxlintInstalled.FullName ($member.Substring('extension/'.Length).Replace('/', '\'))

        if ((Get-FileSha256 -Path $installedMember) -ne $nativeOxlintMembers[$member]) {
          throw ('Installed native Oxlint member does not match its pinned VSIX bytes: ' + $member)
        }
      }
    }

    $testExtensionRoot = Join-Path $testRoot 'acceptance-driver'

    New-Item -ItemType Directory -Path $testExtensionRoot | Out-Null

    [System.IO.File]::WriteAllText((Join-Path $testExtensionRoot 'package.json'), '{"name":"hesperia-acceptance-driver","publisher":"hesperia-tests","version":"0.0.0","engines":{"vscode":"*"}}', [System.Text.UTF8Encoding]::new($false))

    $vsixHash = Get-FileSha256 -Path ([System.IO.Path]::GetFullPath($VsixPath))

    $expectation = @{
      extensionPath = $installedExtensions[0].FullName
      version = [string]$vsixPackage.version
      vsixSha256 = $vsixHash
    }

    [System.IO.File]::WriteAllText((Join-Path $testRoot 'installed-editor-expectation.json'), ($expectation | ConvertTo-Json), [System.Text.UTF8Encoding]::new($false))
  } else {
    New-Item -ItemType Directory -Path (Join-Path $testRoot 'node_modules') | Out-Null
    New-Item -ItemType Directory -Path (Join-Path $testRoot 'node_modules\@hesperia') | Out-Null
    New-Item -ItemType Junction -Path (Join-Path $testRoot 'node_modules\hesperia') -Target (Join-Path $packageRoot 'packages\hesperia') | Out-Null
    New-Item -ItemType Junction -Path (Join-Path $testRoot 'node_modules\@hesperia\language-server') -Target (Join-Path $packageRoot 'packages\language-server') | Out-Null
  }

  if ($nativeOxlintMode) {
    [System.IO.File]::WriteAllText((Join-Path $testRoot 'package.json'), '{"name":"hesperia-editor-test","private":true,"type":"module","devDependencies":{"oxlint":"1.82.0"}}', [System.Text.UTF8Encoding]::new($false))
  } elseif ($nativeEslintMode) {
    $workspaceManifest = [ordered]@{
      name = 'hesperia-editor-test'
      private = $true
      type = 'module'
      devDependencies = [ordered]@{
        '@typescript-eslint/parser' = '8.71.2'
        eslint = '10.16.0'
        typescript = '6.0.3'
      }
    }
    [System.IO.File]::WriteAllText((Join-Path $testRoot 'package.json'), ($workspaceManifest | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))
  } else {
    Set-Content -LiteralPath (Join-Path $testRoot 'package.json') -Encoding UTF8 -Value '{"name":"hesperia-editor-test","private":true,"type":"module"}'
  }

  New-Item -ItemType Directory -Path (Join-Path $testRoot '.vscode') | Out-Null

  if ($nativeOxlintMode) {
    $workspaceSettings = [ordered]@{ 'js/ts.tsserver.automaticTypeAcquisition.enabled' = $false; 'editor.formatOnSave' = $false; 'oxc.enable.oxlint' = $true; 'oxc.enable.oxfmt' = $false }
    [System.IO.File]::WriteAllText((Join-Path $testRoot '.vscode\settings.json'), ($workspaceSettings | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))
  } elseif ($nativeEslintMode) {
    $workspaceSettings = [ordered]@{
      'js/ts.tsserver.automaticTypeAcquisition.enabled' = $false
      'editor.formatOnSave' = $false
      'editor.codeActionsOnSave' = [ordered]@{
        'source.fixAll' = 'never'
        'source.fixAll.eslint' = 'never'
        'source.organizeImports' = 'never'
      }
      'eslint.validate' = @('hesperia-tsx')
    }
    [System.IO.File]::WriteAllText((Join-Path $testRoot '.vscode\settings.json'), ($workspaceSettings | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))
  } else {
    Set-Content -LiteralPath (Join-Path $testRoot '.vscode\settings.json') -Encoding UTF8 -Value '{"js/ts.tsserver.automaticTypeAcquisition.enabled":false}'
  }

  $appConfig = if ($nativeEslintMode) {
    '{"lint":{"engine":"eslint"}}'
  } elseif ($nativeOxlintMode) {
    '{}'
  } else {
    ''
  }
  [System.IO.File]::WriteAllText((Join-Path $testRoot 'hesperia.config.json'), $appConfig)

  Set-Content -LiteralPath (Join-Path $testRoot 'tsconfig.json') -Encoding UTF8 -Value '{"compilerOptions":{"strict":true,"skipLibCheck":true,"lib":["ESNext","DOM"],"target":"ESNext","module":"ESNext","moduleResolution":"Bundler","types":[]}}'

  $cat = [char]::ConvertFromUtf32(0x1F408)
  $apiSource = 'export const message = "ready";'
  $shellSource = 'import { message } from "./api";' + "`r`n" + 'export default function App(){ return <html><head><title>Shell</title></head><body><main>{message}</main></body></html>; }'
  $source = 'import { message } from "../api"; export function App(){' + "`r`n" + ' const emoji = "' + $cat + '"; const field = <input />;' + "`r`n" + ' return <div title={field.value}>{message}{field.missing()}</div>;' + "`r`n" + '}'

  Set-Content -LiteralPath (Join-Path $testRoot 'api.ts') -Encoding UTF8 -Value $apiSource

  Set-Content -LiteralPath (Join-Path $testRoot 'app.tsx') -Encoding UTF8 -Value $shellSource

  Set-Content -LiteralPath (Join-Path $testRoot 'src\App.tsx') -Encoding UTF8 -Value $source

  if ($nativeEslintMode) {
    $nativeFixtureRoot = Join-Path $extensionRoot 'tests\fixtures\installed-eslint-cold'
    $nativeRouteDirectory = Join-Path $testRoot 'src\routes'
    New-Item -ItemType Directory -Path $nativeRouteDirectory | Out-Null
    Copy-Item -LiteralPath (Join-Path $nativeFixtureRoot 'page.before.tsx') -Destination (Join-Path $nativeRouteDirectory '+page.tsx')
    Copy-Item -LiteralPath (Join-Path $nativeFixtureRoot 'eslint.config.mjs') -Destination (Join-Path $testRoot 'eslint.config.mjs')

    $userSettingsDirectory = Join-Path $testRoot 'user-data\User'
    New-Item -ItemType Directory -Path $userSettingsDirectory -Force | Out-Null
    $userSettings = [ordered]@{
      'extensions.autoCheckUpdates' = $false
      'extensions.autoUpdate' = 'off'
      'window.restoreWindows' = 'none'
      'workbench.startupEditor' = 'none'
    }
    [System.IO.File]::WriteAllText((Join-Path $userSettingsDirectory 'settings.json'), ($userSettings | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))

    $nativeRoute = Join-Path $nativeRouteDirectory '+page.tsx'
    $nativeRouteAfter = Join-Path $nativeFixtureRoot 'page.after.tsx'
    $nativeExpectationPath = Join-Path $testRoot 'cold-eslint-expectation.json'
    $nativeHostReceiptPath = Join-Path $testRoot 'cold-eslint-host-receipt.json'
    $nativeEslintManifestPath = Join-Path $nativeEslintInstalled.FullName 'package.json'
    $hesperiaManifestPath = Join-Path $installedExtensions[0].FullName 'package.json'
    $nativeExpectation = @{
      app = $testRoot
      eslint = @{
        path = $nativeEslintInstalled.FullName
        version = '3.0.34'
        manifestSha256 = (Get-FileSha256 -Path $nativeEslintManifestPath)
      }
      hesperia = @{
        path = $installedExtensions[0].FullName
        version = [string]$vsixPackage.version
        manifestSha256 = (Get-FileSha256 -Path $hesperiaManifestPath)
      }
      beforeSha256 = (Get-FileSha256 -Path $nativeRoute)
      afterSha256 = (Get-FileSha256 -Path $nativeRouteAfter)
      receipt = $nativeHostReceiptPath
    }
    [System.IO.File]::WriteAllText($nativeExpectationPath, ($nativeExpectation | ConvertTo-Json -Depth 6), [System.Text.UTF8Encoding]::new($false))
  }

  if ($nativeOxlintMode) {
    $nativeFixtureRoot = Join-Path $extensionRoot 'tests\fixtures\installed-eslint-cold'
    $nativeRouteDirectory = Join-Path $testRoot 'src\routes'
    New-Item -ItemType Directory -Path $nativeRouteDirectory | Out-Null
    Copy-Item -LiteralPath (Join-Path $nativeFixtureRoot 'page.before.tsx') -Destination (Join-Path $nativeRouteDirectory '+page.tsx')
    [System.IO.File]::WriteAllText((Join-Path $testRoot '.oxlintrc.json'), '{"rules":{"object-shorthand":"warn"}}', [System.Text.UTF8Encoding]::new($false))

    $userSettingsDirectory = Join-Path $testRoot 'user-data\User'
    New-Item -ItemType Directory -Path $userSettingsDirectory -Force | Out-Null
    $userSettings = [ordered]@{
      'extensions.autoCheckUpdates' = $false
      'extensions.autoUpdate' = 'off'
      'window.restoreWindows' = 'none'
      'workbench.startupEditor' = 'none'
    }
    [System.IO.File]::WriteAllText((Join-Path $userSettingsDirectory 'settings.json'), ($userSettings | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))

    $nativeRoute = Join-Path $nativeRouteDirectory '+page.tsx'
    $nativeRouteAfter = Join-Path $nativeFixtureRoot 'page.after.tsx'
    $nativeExpectationPath = Join-Path $testRoot 'cold-oxlint-expectation.json'
    $nativeHostReceiptPath = Join-Path $testRoot 'cold-oxlint-host-receipt.json'
    $nativeProcessRequest = Join-Path $testRoot 'cold-oxlint-process-request.json'
    $nativeProcessReceipt = Join-Path $testRoot 'cold-oxlint-process-receipt.json'
    $nativeBindingPath = Join-Path $testRoot 'node_modules\@oxlint\binding-win32-x64-msvc\oxlint.win32-x64-msvc.node'
    $nativeNodePath = [System.IO.Path]::GetFullPath((Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source)
    $nativeBinding = Get-Item -LiteralPath $nativeBindingPath
    $nativeBindingLength = $nativeBinding.Length
    $nativeBindingWriteTime = $nativeBinding.LastWriteTimeUtc
    if ((Get-FileSha256 -Path $nativeBindingPath) -ne '7ec17c313adb49e22e3a3cf573a5fb4c3dc08192da7618e65d280ee9422685e4') {
      throw 'The staged Oxlint native binding differs from the pinned package.'
    }
    $nativeOxlintManifestPath = Join-Path $nativeOxlintInstalled.FullName 'package.json'
    $hesperiaManifestPath = Join-Path $installedExtensions[0].FullName 'package.json'
    $nativeExpectation = @{
      app = $testRoot
      oxlint = @{
        path = $nativeOxlintInstalled.FullName
        version = '1.64.1'
        manifestSha256 = (Get-FileSha256 -Path $nativeOxlintManifestPath)
      }
      hesperia = @{
        path = $installedExtensions[0].FullName
        version = [string]$vsixPackage.version
        manifestSha256 = (Get-FileSha256 -Path $hesperiaManifestPath)
      }
      beforeSha256 = (Get-FileSha256 -Path $nativeRoute)
      afterSha256 = (Get-FileSha256 -Path $nativeRouteAfter)
      receipt = $nativeHostReceiptPath
      processObservation = @{ requestPath = $nativeProcessRequest; receiptPath = $nativeProcessReceipt }
    }
    [System.IO.File]::WriteAllText($nativeExpectationPath, ($nativeExpectation | ConvertTo-Json -Depth 6), [System.Text.UTF8Encoding]::new($false))
  }

  $arguments = @(
    ('--extensionDevelopmentPath="' + $testExtensionRoot + '"'),
    ('--extensionTestsPath="' + $testHost + '"'),
    ('--user-data-dir="' + (Join-Path $testRoot 'user-data') + '"'),
    ('--extensions-dir="' + (Join-Path $testRoot 'extensions') + '"'),
    '--disable-workspace-trust', '--disable-gpu', '--skip-welcome', '--skip-release-notes', '--new-window',
    ('"' + $testRoot + '"')
  )

  if ($coverageEnabled) {
    $observerStartedAt = [DateTime]::UtcNow.ToString('o')
    $deadline = [DateTime]::UtcNow.AddSeconds($testBudgetSeconds)
    $env:HESPERIA_EDITOR_COVERAGE_ADMISSION_DEADLINE = ([DateTimeOffset]$deadline).ToUnixTimeMilliseconds().ToString([Globalization.CultureInfo]::InvariantCulture)
  }

  $previousNativeOxlintExpectation = $env:HESPERIA_COLD_OXLINT_EXPECTATION
  if ($nativeOxlintMode) { $env:HESPERIA_COLD_OXLINT_EXPECTATION = $nativeExpectationPath }
  $previousNativeEslintExpectation = $env:HESPERIA_COLD_ESLINT_EXPECTATION

  if ($nativeEslintMode) { $env:HESPERIA_COLD_ESLINT_EXPECTATION = $nativeExpectationPath }

  try { $testProcess = Start-Process -FilePath $CodePath -ArgumentList $arguments -WindowStyle Hidden -PassThru } finally {
    if ($null -eq $previousNativeOxlintExpectation) { Remove-Item Env:HESPERIA_COLD_OXLINT_EXPECTATION -ErrorAction SilentlyContinue } else { $env:HESPERIA_COLD_OXLINT_EXPECTATION = $previousNativeOxlintExpectation }
    if ($null -eq $previousNativeEslintExpectation) { Remove-Item Env:HESPERIA_COLD_ESLINT_EXPECTATION -ErrorAction SilentlyContinue }
    else { $env:HESPERIA_COLD_ESLINT_EXPECTATION = $previousNativeEslintExpectation }
  }

  $codeLaunchPid = $testProcess.Id
  $null = $testProcess.Handle

  if ($coverageEnabled) {
    $launchCreationTime = [HesperiaNativeProcess]::CreationTime($testProcess.Handle)
    $launchInfo = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $codeLaunchPid" -ErrorAction Stop

    if ($null -eq $launchInfo) { throw 'VS Code launcher disappeared before native attachment.' }

    $snapshotCreationTime = ([datetime]$launchInfo.CreationDate).ToUniversalTime()

    $testProcess.Refresh()

    if ([HesperiaNativeProcess]::HasExited($testProcess.Handle)) { throw 'VS Code launcher exited before native attachment.' }

    $launchRecord = [pscustomobject]@{
      pid = $codeLaunchPid
      parentPid = [int]$launchInfo.ParentProcessId
      processName = [string]$launchInfo.Name
      executablePath = [string]$launchInfo.ExecutablePath
      commandLine = [string]$launchInfo.CommandLine
      creationTime = $launchCreationTime.ToString('o')
      attached = $true
      attachedAt = [DateTime]::UtcNow.ToString('o')
      exitObserved = $false
      exitObservedAt = ''
      processExitTime = ''
      exitCode = $null
      processHandle = $testProcess
      nativeHandle = $testProcess.Handle
    }
    $ownedProcessIds[[string]$codeLaunchPid] = $true

    $processEvents.Add($launchRecord)

    if (
      -not (Test-SameNativeCreationTime $launchCreationTime $snapshotCreationTime) -or
      $launchRecord.parentPid -le 0 -or
      [string]::IsNullOrWhiteSpace($launchRecord.executablePath) -or
      [string]::IsNullOrWhiteSpace($launchRecord.commandLine) -or
      [string]::Compare([System.IO.Path]::GetFullPath($launchRecord.executablePath), [System.IO.Path]::GetFullPath($CodePath), $true) -ne 0
    ) {
      throw 'VS Code launcher process snapshot does not match its retained kernel process identity.'
    }
  }

  if (-not $coverageEnabled) { $deadline = [DateTime]::UtcNow.AddSeconds($testBudgetSeconds) }

  if ($coverageEnabled) {
    while (-not [HesperiaNativeProcess]::HasExited($launchRecord.nativeHandle) -and [DateTime]::UtcNow -lt $deadline) {
      Receive-ProcessStarts

      Start-Sleep -Milliseconds 20
    }

    if (-not [HesperiaNativeProcess]::HasExited($launchRecord.nativeHandle)) {
      throw ('VS Code instrumented extension tests exceeded ' + $testBudgetSeconds + ' seconds.')
    }
  } else {
    $nextOxlintObservation = [DateTime]::MinValue
    while (-not $testProcess.HasExited -and [DateTime]::UtcNow -lt $deadline) {
      if ($nativeOxlintMode -and -not $nativeOxlintProcess -and [DateTime]::UtcNow -ge $nextOxlintObservation -and
          (Test-Path -LiteralPath $nativeProcessRequest -PathType Leaf)) {
        $observationRequest = Get-Content -LiteralPath $nativeProcessRequest -Raw | ConvertFrom-Json
        $nativeOxlintProcess = Get-InstalledOxlintProcess $testProcess ([int]$observationRequest.hostPid) $nativeBindingPath $nativeNodePath
        $nextOxlintObservation = [DateTime]::UtcNow.AddMilliseconds(200)
        if ($nativeOxlintProcess) {
          $pending = $nativeProcessReceipt + '.pending'
          [System.IO.File]::WriteAllText($pending, ($nativeOxlintProcess.evidence | ConvertTo-Json -Depth 4), [System.Text.UTF8Encoding]::new($false))
          [System.IO.File]::Move($pending, $nativeProcessReceipt)
        }
      }
      Start-Sleep -Milliseconds 20

      $testProcess.Refresh()
    }

    if (-not $testProcess.HasExited) { throw 'VS Code extension tests exceeded 45 seconds.' }
  }

  if ($coverageEnabled) { Receive-ProcessStarts }

  $resultPath = Join-Path $testRoot 'editor-result.json'

  if ($nativeOxlintMode) {
    $nativeHostReceiptPath = Join-Path $testRoot 'cold-oxlint-host-receipt.json'
    if (-not (Test-Path -LiteralPath $nativeHostReceiptPath -PathType Leaf)) { throw 'The native Oxlint host receipt is absent.' }
    $nativeHostReceipt = Get-Content -LiteralPath $nativeHostReceiptPath -Raw | ConvertFrom-Json
    if ($nativeHostReceipt.state -ne 'native-oxlint-cold-passed') { throw 'The native Oxlint host refused.' }
    if (-not $nativeOxlintProcess -or $testProcess.ExitCode -ne 0 -or
        $nativeHostReceipt.observedOxlintPid -ne $nativeOxlintProcess.process.Id -or
        -not $nativeOxlintProcess.process.WaitForExit(5000) -or $nativeOxlintProcess.process.ExitCode -ne 0) {
      throw 'The observed native Oxlint and Code processes did not retire successfully.'
    }
    $nativeOxlintProcess.evidence.exitCode = $nativeOxlintProcess.process.ExitCode
    $nativeOxlintProcess.evidence.exitTime = $nativeOxlintProcess.process.ExitTime.ToUniversalTime().ToString('o')
    $afterBinding = Get-Item -LiteralPath $nativeBindingPath
    if ($afterBinding.Length -ne $nativeBindingLength -or $afterBinding.LastWriteTimeUtc -ne $nativeBindingWriteTime) {
      throw 'The staged Oxlint binding changed during the editor test.'
    }
    $oxlintPackagePath = Join-Path $testRoot 'node_modules\oxlint\package.json'
    $oxlintPackage = Get-Content -LiteralPath $oxlintPackagePath -Raw | ConvertFrom-Json
    if ($oxlintPackage.name -ne 'oxlint' -or $oxlintPackage.version -ne '1.82.0') { throw 'The application Oxlint package is not pinned.' }
    $oxlintMembers = [ordered]@{
      'node_modules\oxlint\bin\oxlint' = 'ecab4e2f1bebaab1a3306620bee562ec16e8cb83dd5fb739b94a5aae3c9e34bd'
      'node_modules\oxlint\dist\cli.js' = 'd07f5e241742b952d436bac99ba2b22010ce56fcc6b47f22a70d3317d8d78400'
      'node_modules\@oxlint\binding-win32-x64-msvc\oxlint.win32-x64-msvc.node' = '7ec17c313adb49e22e3a3cf573a5fb4c3dc08192da7618e65d280ee9422685e4'
    }
    foreach ($member in $oxlintMembers.Keys) {
      if ((Get-FileSha256 -Path (Join-Path $testRoot $member)) -ne $oxlintMembers[$member]) { throw ('Installed Oxlint member differs from the pinned package: ' + $member) }
    }
    $evidenceDirectory = Join-Path (Split-Path -Parent ([System.IO.Path]::GetFullPath($ReceiptPath))) 'native-oxlint-cold-evidence'
    New-Item -ItemType Directory -Path $evidenceDirectory -Force | Out-Null
    $persistedHost = Join-Path $evidenceDirectory 'cold-oxlint-host-receipt.json'
    Copy-Item -LiteralPath $nativeHostReceiptPath -Destination $persistedHost -Force
    if (Test-Path -LiteralPath (Join-Path $testRoot 'user-data\logs')) { Copy-Item -LiteralPath (Join-Path $testRoot 'user-data\logs') -Destination (Join-Path $evidenceDirectory 'logs') -Recurse }
    $result = [pscustomobject]@{
      state = 'cold-native-oxlint-installed-passed'; passed = $true
      checks = @('Hesperia TSX cold Oxlint diagnostics, native fix and Compiler ownership')
      installedArtifact = [pscustomobject]@{ id = 'hesperia.hesperia-vscode'; version = [string]$vsixPackage.version; vsixSha256 = $vsixHash }
      oxlint = [pscustomobject]@{ id = 'oxc.oxc-vscode'; version = '1.64.1'; vsixSha256 = $nativeOxlintVsixHash; extensionPath = $nativeOxlintInstalled.FullName }
      applicationOxlint = [pscustomobject]@{ version = [string]$oxlintPackage.version; packagePath = $oxlintPackagePath; packageSha256 = (Get-FileSha256 -Path $oxlintPackagePath) }
      packageMembers = $oxlintMembers; nativeProcessEvidence = $nativeOxlintProcess.evidence; host = $nativeHostReceipt
      evidence = [pscustomobject]@{ hostReceipt = [pscustomobject]@{ path = $persistedHost; sha256 = (Get-FileSha256 -Path $persistedHost) } }
    }
    [System.IO.File]::WriteAllText($resultPath, ($result | ConvertTo-Json -Depth 10), [System.Text.UTF8Encoding]::new($false))
  } elseif ($nativeEslintMode) {
    $nativeHostReceiptPath = Join-Path $testRoot 'cold-eslint-host-receipt.json'

    if (-not (Test-Path -LiteralPath $nativeHostReceiptPath -PathType Leaf)) {
      throw ('VS Code exited without the native ESLint host receipt (exit ' + $testProcess.ExitCode + '); isolated logs remain under ' + (Join-Path $testRoot 'user-data\logs'))
    }

    $nativeHostReceipt = Get-Content -LiteralPath $nativeHostReceiptPath -Raw | ConvertFrom-Json

    if ($nativeHostReceipt.state -ne 'native-eslint-cold-passed') { throw 'Native ESLint host did not record its complete assertions.' }

    $eslintLogs = @(Get-ChildItem -LiteralPath (Join-Path $testRoot 'user-data\logs') -Filter 'ESLint.log' -File -Recurse | Where-Object { $_.FullName -match 'dbaeumer\.vscode-eslint' })

    if ($eslintLogs.Count -ne 1) { throw 'The isolated VS Code profile did not produce exactly one external ESLint log.' }

    $eslintLogText = Get-Content -LiteralPath $eslintLogs[0].FullName -Raw
    $loadedMatch = [regex]::Match($eslintLogText, '(?im)^.*ESLint library loaded from:\s*(?<path>.+?)\s*$')

    if (-not $loadedMatch.Success) { throw 'External ESLint did not report the loaded library path.' }

    $loadedEslintPath = [System.IO.Path]::GetFullPath($loadedMatch.Groups['path'].Value)
    $nodeModulesRoot = [System.IO.Path]::GetFullPath((Join-Path $testRoot 'node_modules')).TrimEnd('\') + '\'

    if (-not $loadedEslintPath.StartsWith($nodeModulesRoot, [StringComparison]::OrdinalIgnoreCase)) {
      throw ('ESLint resolved outside the installed application node_modules: ' + $loadedEslintPath)
    }

    if (-not (Test-Path -LiteralPath $loadedEslintPath -PathType Leaf)) { throw 'The reported local ESLint module file is missing.' }

    $loadedEslintPackageRoot = Split-Path -Parent (Split-Path -Parent $loadedEslintPath)
    $loadedEslintPackage = Get-Content -LiteralPath (Join-Path $loadedEslintPackageRoot 'package.json') -Raw | ConvertFrom-Json

    if ($loadedEslintPackage.name -ne 'eslint' -or $loadedEslintPackage.version -ne '10.16.0') { throw 'The native ESLint extension did not load the pinned application ESLint package.' }

    $nativeEvidenceDirectory = Join-Path (Split-Path -Parent ([System.IO.Path]::GetFullPath($ReceiptPath))) 'native-eslint-cold-evidence'
    New-Item -ItemType Directory -Path $nativeEvidenceDirectory -Force | Out-Null
    $persistedHostReceipt = Join-Path $nativeEvidenceDirectory 'cold-eslint-host-receipt.json'
    $persistedEslintLog = Join-Path $nativeEvidenceDirectory 'ESLint.log'
    Copy-Item -LiteralPath $nativeHostReceiptPath -Destination $persistedHostReceipt -Force
    Copy-Item -LiteralPath $eslintLogs[0].FullName -Destination $persistedEslintLog -Force

    $result = [pscustomobject]@{
      state = 'cold-native-eslint-installed-passed'
      passed = $true
      checks = @('Hesperia TSX cold ESLint diagnostics, native fix and Compiler ownership')
      installedArtifact = [pscustomobject]@{
        id = 'hesperia.hesperia-vscode'
        version = [string]$vsixPackage.version
        vsixSha256 = $vsixHash
      }
      eslint = [pscustomobject]@{
        id = 'dbaeumer.vscode-eslint'
        version = [string]$nativeEslintPackage.version
        vsixSha256 = $nativeEslintVsixHash
        extensionPath = $nativeEslintInstalled.FullName
      }
      loadedEslint = [pscustomobject]@{
        version = [string]$loadedEslintPackage.version
        path = $loadedEslintPath
        sha256 = (Get-FileSha256 -Path $loadedEslintPath)
      }
      host = $nativeHostReceipt
      evidence = [pscustomobject]@{
        hostReceipt = [pscustomobject]@{
          path = $persistedHostReceipt
          sha256 = (Get-FileSha256 -Path $persistedHostReceipt)
        }
        eslintLog = [pscustomobject]@{
          path = $persistedEslintLog
          sha256 = (Get-FileSha256 -Path $persistedEslintLog)
        }
      }
    }

    [System.IO.File]::WriteAllText($resultPath, ($result | ConvertTo-Json -Depth 10), [System.Text.UTF8Encoding]::new($false))
  } else {
    if (-not (Test-Path -LiteralPath $resultPath)) {
      throw ('VS Code exited without the existing editor result report (exit ' + $testProcess.ExitCode + '); isolated logs remain under ' + (Join-Path $testRoot 'user-data\logs'))
    }

    $result = Get-Content -LiteralPath $resultPath -Raw | ConvertFrom-Json
  }

  if (-not $result.passed) { throw $result.error }

  if ($installedMode) {
    if ($null -eq $result.installedArtifact) { throw 'Installed acceptance has no Hesperia artifact identity evidence.' }

    if ($nativeOxlintMode) {
      if ($result.state -ne 'cold-native-oxlint-installed-passed' -or @($result.checks).Count -ne 1) { throw 'Native Oxlint acceptance did not record the one cold check.' }
    } elseif ($nativeEslintMode) {
      if ($result.state -ne 'cold-native-eslint-installed-passed' -or @($result.checks).Count -ne 1) { throw 'Native ESLint acceptance did not record the one cold check.' }
    } elseif (@($result.checks).Count -ne 19) { throw 'Installed acceptance did not produce all nineteen checks.' }
  }

  if ($ReceiptPath) {
    Copy-Item -LiteralPath $resultPath -Destination ([System.IO.Path]::GetFullPath($ReceiptPath))
  }

  if ($coverageEnabled) {
    Copy-Item -LiteralPath (Join-Path $testRoot 'editor-result.json') -Destination (Join-Path $coverageOutput 'editor-result.json')

    $hostStart = Read-OwnerReceipt (Join-Path $coverageOutput 'extension-host-start.json')
    $serverStart = Read-OwnerReceipt (Join-Path $coverageOutput 'language-server-start.json')

    Receive-ProcessStarts

    Write-NativeObservation @($hostStart, $serverStart)

    $logRoot = Join-Path $testRoot 'user-data\logs'

    if (Test-Path -LiteralPath $logRoot) {
      $buildDirectory = Split-Path -Parent $testExtensionRoot
      $evidenceDirectory = Join-Path $buildDirectory 'editor-evidence'
      New-Item -ItemType Directory -Path $evidenceDirectory -Force | Out-Null

      Copy-Item -LiteralPath $logRoot -Destination $evidenceDirectory -Recurse

      Write-Output ('VS Code isolated logs preserved under ' + (Join-Path $evidenceDirectory 'logs'))
    }
  }

  $passed = $true

  Write-Output ('VS Code extension checks passed: ' + ($result.checks -join ', '))
} catch {
  $testFailureMessage = $_.Exception.Message

  if ($installedMode -and $ReceiptPath) {
    try {
      $failureEvidence = Join-Path (Split-Path -Parent ([System.IO.Path]::GetFullPath($ReceiptPath))) ('failed-editor-' + [System.IO.Path]::GetFileName($testRoot))

      New-Item -ItemType Directory -Path $failureEvidence -Force | Out-Null

      [System.IO.File]::WriteAllText((Join-Path $failureEvidence 'failure.txt'), $testFailureMessage, [System.Text.UTF8Encoding]::new($false))

      foreach ($relativePath in @('install.stdout.log', 'install.stderr.log', 'native-eslint.install.stdout.log', 'native-eslint.install.stderr.log', 'editor-result.json', 'installed-editor-expectation.json', 'cold-eslint-expectation.json', 'cold-eslint-host-receipt.json', 'cold-oxlint-expectation.json', 'cold-oxlint-host-receipt.json', 'cold-oxlint-process-request.json', 'cold-oxlint-process-receipt.json', 'native-oxlint.install.stdout.log', 'native-oxlint.install.stderr.log', 'user-data\logs')) {
        $sourcePath = Join-Path $testRoot $relativePath

        if (Test-Path -LiteralPath $sourcePath) { Copy-Item -LiteralPath $sourcePath -Destination $failureEvidence -Recurse }
      }
    } catch { Write-Output ('Could not copy installed editor diagnostics: ' + $_.Exception.Message) }
  }

  throw
} finally {
  if ($nativeOxlintMode) {
    $knownOxlintProcess = if ($nativeOxlintProcess) { $nativeOxlintProcess.process } else { $null }
    foreach ($owned in @($knownOxlintProcess, $testProcess)) {
      if (-not $owned) { continue }
      try {
        if (-not $passed -and -not $owned.HasExited) {
          $owned.Kill()
          if (-not $owned.WaitForExit(5000)) { throw "Owned native editor PID $($owned.Id) did not retire after cleanup." }
        }
      } finally { $owned.Dispose() }
    }
  }
  if ($coverageEnabled) {
    try {
      if ($passed) {
        Receive-ProcessStarts
      } else {
        Receive-OwnedProcessTree
      }
    } catch {
      $observerCleanupErrors.Add($_.Exception.Message)

      Write-Output ('Process observer cleanup: ' + $_.Exception.Message)
    }

    if (-not $passed) {
      $forcedPids = @()

      $cleanupRecords = @($processEvents)
      [array]::Reverse($cleanupRecords)

      foreach ($record in $cleanupRecords) {
        if ($record.attached -and $null -ne $record.processHandle) {
          $canTerminate = $false
          $handleOnlyVerification = $false

          try {
            $currentSnapshot = Get-LiveRetainedProcessSnapshot $record
            $canTerminate = $null -ne $currentSnapshot

            if (-not $canTerminate -and (Test-RetainedHandleGeneration $record)) {
              $canTerminate = $true
              $handleOnlyVerification = $true
            }
          } catch {
            if (Test-RetainedHandleGeneration $record) {
              $canTerminate = $true
              $handleOnlyVerification = $true
            } else {
              $record.processHandle.Refresh()

              if (-not [HesperiaNativeProcess]::HasExited($record.nativeHandle)) {
                $cleanupFailures.Add([pscustomobject]@{
                  pid = $record.pid
                  parentPid = $record.parentPid
                  processName = $record.processName
                  executablePath = $record.executablePath
                  creationTime = $record.creationTime
                  commandLine = $record.commandLine
                  identityVerifiedByRetainedHandle = $false
                  stillLive = $true
                  error = $_.Exception.Message
                })
              }
            }
          }

          if ($canTerminate) {
            $terminationWaitPending = $false

            try {
              $record.processHandle.Refresh()

              if (-not [HesperiaNativeProcess]::HasExited($record.nativeHandle)) {
                if ($handleOnlyVerification -and -not (Test-RetainedHandleGeneration $record)) {
                  throw 'Retained kernel handle no longer matches its recorded process creation identity.'
                }

                $terminationWaitPending = $true

                $record.processHandle.Kill()

                $terminationWaitPending = $false

                $record.processHandle.WaitForExit(5000) | Out-Null

                $record.processHandle.Refresh()

                if (-not [HesperiaNativeProcess]::HasExited($record.nativeHandle)) {
                  throw 'Owned process remained live after termination through its retained handle.'
                }

                $forcedPids += [int]$record.pid
                $forcedCleanup = $true
              }
            } catch {
              $cleanupError = $_.Exception.Message

              try { $record.processHandle.Refresh() } catch { }

              $stillLive = $true
              $sameGeneration = $false

              try {
                if ($terminationWaitPending) { $record.processHandle.WaitForExit(5000) | Out-Null }

                $stillLive = -not [HesperiaNativeProcess]::HasExited($record.nativeHandle)
                $sameGeneration = Test-SameNativeCreationTime ([HesperiaNativeProcess]::CreationTime($record.nativeHandle)) ([datetime]$record.creationTime)
              } catch {
                $cleanupError += '; Could not reconcile retained process handle: ' + $_.Exception.Message
              }

              if ($stillLive -or -not $sameGeneration) {
                $cleanupFailures.Add([pscustomobject]@{
                  pid = $record.pid
                  parentPid = $record.parentPid
                  processName = $record.processName
                  executablePath = $record.executablePath
                  creationTime = $record.creationTime
                  commandLine = $record.commandLine
                  identityVerifiedByRetainedHandle = $sameGeneration
                  stillLive = $stillLive
                  error = $cleanupError
                })

                if ($stillLive) { $forcedCleanup = $true }
              }
            }
          }
        }
      }

      if (($forcedCleanup -or $cleanupFailures.Count -gt 0) -and (Test-Path -LiteralPath $coverageOutput)) {
        $cleanup = [pscustomobject]@{
          format = 'hesperia-editor-forced-cleanup'
          runId = (Get-Content -LiteralPath $env:HESPERIA_EDITOR_COVERAGE_CONFIG -Raw | ConvertFrom-Json).runId
          pids = $forcedPids
          failures = @($cleanupFailures)
        }

        [System.IO.File]::WriteAllText((Join-Path $coverageOutput 'forced-cleanup.json'), ($cleanup | ConvertTo-Json -Compress), [System.Text.UTF8Encoding]::new($false))
      }

      if ($verificationControl) {
        try { Assert-IsolatedFixtureProcessScopeClear } catch {
          $observerCleanupErrors.Add($_.Exception.Message)

          Write-Output ('Private kill control fixture cleanup: ' + $_.Exception.Message)
        }
      }
    }

    if (-not $passed -and (Test-Path -LiteralPath $coverageOutput)) {
      $diagnosticEvents = @($processEvents | ForEach-Object {
        $stillLive = $false

        if ($null -ne $_.processHandle) {
          try {
            $stillLive = -not [HesperiaNativeProcess]::HasExited($_.nativeHandle)

            if (-not $stillLive -and -not $_.exitObserved) {
              $_.exitCode = [HesperiaNativeProcess]::ExitCode($_.nativeHandle)
              $_.exitObservedAt = [DateTime]::UtcNow.ToString('o')
              $_.processExitTime = [HesperiaNativeProcess]::ExitTime($_.nativeHandle).ToString('o')
              $_.exitObserved = $true
            }
          } catch { $observerCleanupErrors.Add('PID ' + $_.pid + ': ' + $_.Exception.Message) }
        }

        [pscustomobject]@{
          pid = $_.pid
          parentPid = $_.parentPid
          processName = $_.processName
          executablePath = $_.executablePath
          commandLine = $_.commandLine
          creationTime = $_.creationTime
          attached = $_.attached
          attachedAt = $_.attachedAt
          exitObserved = $_.exitObserved
          exitObservedAt = $_.exitObservedAt
          processExitTime = $_.processExitTime
          exitCode = $_.exitCode
          stillLive = $stillLive
        }
      })

      try {
        $diagnostic = [pscustomobject]@{
          format = 'hesperia-editor-native-process-failure'
          version = 1
          runId = (Get-Content -LiteralPath $env:HESPERIA_EDITOR_COVERAGE_CONFIG -Raw | ConvertFrom-Json).runId
          observerStartedAt = $observerStartedAt
          codeLaunchPid = $codeLaunchPid
          observedAt = [DateTime]::UtcNow.ToString('o')
          failure = $testFailureMessage
          observerErrors = @($observerCleanupErrors)
          forcedPids = @($forcedPids)
          cleanupFailures = @($cleanupFailures)
          events = $diagnosticEvents
          observerDiagnostics = [pscustomobject]@{
            receiveCalls = $observerReceiveCalls
            ownerReceiptParseFailures = $ownerReceiptParseFailures
            treeSweepsDeferredUntilOwners = $treeSweepsDeferredUntilOwners
            treeSweepsDeferredUntilLauncherExit = $treeSweepsDeferredUntilLauncherExit
            treeSweepPerformedAfterLauncherExit = $treeSweepPerformedAfterLauncherExit
            testBudgetSeconds = $testBudgetSeconds
            treeSweepIntervalMilliseconds = $treeSweepIntervalMilliseconds
            nativeLanguageServerAckWritten = $nativeLanguageServerAckWritten
            nativeLanguageServerAckErrors = @($nativeLanguageServerAckErrors)
            fixtureProcessScope = $fixtureProcessScopeEvidence
            ownerAdmissions = @($ownerAdmissionDiagnostics)
            ownerAdmissionFailures = @($ownerAdmissionFailures)
            treeSweeps = @($treeSweepDiagnostics)
          }
        }

        [System.IO.File]::WriteAllText((Join-Path $coverageOutput 'native-process-failure.json'), ($diagnostic | ConvertTo-Json -Depth 8 -Compress), [System.Text.UTF8Encoding]::new($false))
      } catch { Write-Output ('Could not write native process failure diagnostics: ' + $_.Exception.Message) }
    }

    $cleanupFailurePids = @($cleanupFailures | Where-Object { $_.stillLive } | ForEach-Object { [int]$_.pid })

    foreach ($record in $processEvents) {
      if ($null -ne $record.processHandle -and $record.pid -notin $cleanupFailurePids) { $record.processHandle.Dispose() }
    }

    if ($forcedCleanup) { Write-Output 'Editor capture rejected after forced owned-process cleanup or an owned process cleanup failure.' }

    foreach ($failure in $cleanupFailures) {
      if ($failure.stillLive) {
        Write-Output ('Owned process remains live and requires reconciliation: PID ' + $failure.pid + ', creation ' + $failure.creationTime + ', executable ' + $failure.executablePath + '; ' + $failure.error)
      }
    }
  }

  $junction = Join-Path $testRoot 'node_modules\hesperia'

  if (-not $installedMode -and (Test-Path -LiteralPath $junction)) { (Get-Item -LiteralPath $junction).Delete() }

  $languageServerJunction = Join-Path $testRoot 'node_modules\@hesperia\language-server'

  if (-not $installedMode -and (Test-Path -LiteralPath $languageServerJunction)) { (Get-Item -LiteralPath $languageServerJunction).Delete() }

  if ($passed) {
    if (-not $testRoot.StartsWith($temporaryBase, [StringComparison]::OrdinalIgnoreCase) -or -not ([System.IO.Path]::GetFileName($testRoot)).StartsWith('hesperia-vscode-')) { throw 'Refusing invalid cleanup path.' }

    $cleanupError = $null

    for ($attempt = 1; $attempt -le 8; $attempt++) {
      try {
        Remove-Item -LiteralPath $testRoot -Recurse -Force -ErrorAction Stop

        $cleanupError = $null
        break
      } catch {
        $cleanupError = $_
        $sharingViolation = $false
        $exception = $_.Exception

        while ($null -ne $exception) {
          if ($exception -is [System.IO.IOException] -and ($exception.HResult -band 0xffff) -in @(32, 33)) {
            $sharingViolation = $true
            break
          }

          $exception = $exception.InnerException
        }

        if (-not $sharingViolation -or $attempt -eq 8) { break }

        Start-Sleep -Milliseconds ([Math]::Min(1000, 100 * [Math]::Pow(2, $attempt - 1)))
      }
    }

    if ($null -ne $cleanupError) {
      $lockedFileError =
        $cleanupError.FullyQualifiedErrorId -like 'RemoveFileSystemItemIOError*' -and
        $cleanupError.Exception.Message -match '(?i)(não pode acessar o arquivo|usado por outro processo|used by another process|being used by another process)'

      if (
        $coverageEnabled -and
        $null -ne $fixtureProcessScopeEvidence -and
        @($fixtureProcessScopeEvidence.activeProcessIds).Count -eq 0 -and
        $lockedFileError
      ) {
        Write-Output ('Isolated test workspace retained because its log is still locked; copied logs are under ' + (Join-Path (Split-Path -Parent $testExtensionRoot) 'editor-evidence\logs') + '; fixture path: ' + $testRoot)
      } else {
        throw $cleanupError
      }
    }
  } else { Write-Output ('Test evidence retained in ' + $testRoot) }
}
