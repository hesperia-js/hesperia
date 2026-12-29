[CmdletBinding()]
param(
  [Parameter(Mandatory)][uint32]$DriverProcessId,
  [Parameter(Mandatory)][uint32]$CliProcessId,
  [Parameter(Mandatory)][string]$BunExecutable,
  [Parameter(Mandatory)][string]$CliScript,
  [Parameter(Mandatory)][string]$WorkerExecutable,
  [Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$WorkerSha256,
  [Parameter(Mandatory)][string]$ApplicationDirectory,
  [ValidateRange(1000, 60000)][int]$StartupTimeoutMs = 22000,
  [ValidateRange(1000, 240000)][int]$PhaseTimeoutMs = 195000,
  [ValidateRange(1000, 60000)][int]$JoinTimeoutMs = 26000
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not $IsWindows -or [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture -ne 'X64') {
  throw 'The installed Workerd observer requires Windows x64.'
}

if ($DriverProcessId -eq 0 -or $CliProcessId -eq 0 -or $DriverProcessId -eq $CliProcessId) {
  throw 'Expected distinct driver and CLI process identifiers.'
}

Add-Type -Path (Join-Path $PSScriptRoot 'InstalledWorkerdWindows.cs')
if (-not [Console]::IsInputRedirected -or -not [Console]::IsOutputRedirected) {
  throw 'The installed Workerd observer requires dedicated controller pipes.'
}

$controlInput = [Console]::OpenStandardInput()
$controlOutput = [Console]::Out

function Assert-SamePath([string]$Actual, [string]$Expected) {
  if (-not [IO.Path]::IsPathFullyQualified($Actual) -or
      -not [IO.Path]::IsPathFullyQualified($Expected) -or
      -not [string]::Equals([IO.Path]::GetFullPath($Actual), [IO.Path]::GetFullPath($Expected),
        [StringComparison]::OrdinalIgnoreCase)) {
    throw 'The observed path does not match the selected installed path.'
  }
}

function Read-RunPath([string]$Path, [bool]$IsDirectory) {
  if (-not [IO.Path]::IsPathFullyQualified($Path)) {
    throw 'Expected an absolute installed preview path.'
  }

  $item = Get-Item -LiteralPath $Path -Force

  if ($item.PSIsContainer -ne $IsDirectory -or
      ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
    throw 'Expected a real installed preview file or directory.'
  }

  return $item.FullName
}

function Assert-OriginalDirectories {
  if ([InstalledWorkerdWindows]::Identity($appRoot) -cne $appIdentity -or
      [InstalledWorkerdWindows]::Identity($outputRoot) -cne $outputIdentity) {
    throw 'The original application or output directory was replaced.'
  }
}

function Get-StageConfigCandidate([string]$ConfigPath) {
  if (-not [IO.Path]::IsPathFullyQualified($ConfigPath)) {
    throw 'The original Workerd config argument is not absolute.'
  }

  $config = [IO.Path]::GetFullPath($ConfigPath)

  if (-not [string]::Equals([IO.Path]::GetFileName($config), 'workerd.capnp',
      [StringComparison]::OrdinalIgnoreCase)) {
    throw 'The original Workerd config argument does not select workerd.capnp.'
  }

  $stage = [IO.Path]::GetDirectoryName($config)
  Assert-SamePath ([IO.Path]::GetDirectoryName($stage)) $outputRoot

  if (-not ([IO.Path]::GetFileName($stage).StartsWith('hesperia-workerd-', [StringComparison]::Ordinal))) {
    throw 'The original Workerd argument does not select a package stage under this application.'
  }

  return [ordered]@{ stage = $stage; config = $config }
}

function Read-Stage([string]$ConfigPath) {
  Assert-OriginalDirectories
  $candidate = Get-StageConfigCandidate $ConfigPath
  $stage = Read-RunPath $candidate.stage $true
  $config = Read-RunPath $candidate.config $false
  $stageId = [InstalledWorkerdWindows]::Identity($stage)
  $configId = [InstalledWorkerdWindows]::Identity($config)
  $configDigest = (Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash

  if ([InstalledWorkerdWindows]::Identity($stage) -cne $stageId -or
      [InstalledWorkerdWindows]::Identity($config) -cne $configId) {
    throw 'The original Workerd stage or configuration changed during observation.'
  }

  Assert-OriginalDirectories

  return [ordered]@{
    path = $stage
    id = $stageId
    configPath = $config
    configId = $configId
    configSha256 = $configDigest.ToLowerInvariant()
  }
}

function Assert-Live($Handle, [uint64]$Creation) {
  if ([InstalledWorkerdWindows]::Exited($Handle, 0) -or
      [InstalledWorkerdWindows]::Creation($Handle) -ne $Creation) {
    throw 'The selected original process is no longer live.'
  }
}

function Read-ProcessRow([uint32]$ProcessId) {
  $rows = @(Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$ProcessId" -OperationTimeoutSec 5)

  if ($rows.Count -ne 1) {
    throw 'Could not observe a single row for the original Windows process.'
  }

  return $rows[0]
}

function Assert-Arguments([string[]]$Observed, [string[]]$Expected) {
  if ($Observed.Count -ne $Expected.Count) {
    throw 'The installed process has an unexpected argument count.'
  }

  for ($index = 0; $index -lt $Expected.Count; $index++) {
    if ([IO.Path]::IsPathFullyQualified($Expected[$index])) {
      Assert-SamePath $Observed[$index] $Expected[$index]
    } elseif ($Observed[$index] -cne $Expected[$index]) {
      throw "The original installed argv differs at argument $index."
    }
  }
}

function Assert-CurrentProcess($Handle, [uint64]$Creation, $Row, [uint32]$Parent, [string]$Executable, [string[]]$ExpectedArguments) {
  Assert-ProcessGeneration $Handle $Creation $Row $Parent $Executable
  $actualArguments = [InstalledWorkerdWindows]::Arguments([string]$Row.CommandLine)
  Assert-Arguments $actualArguments $ExpectedArguments
  Assert-Live $Handle $Creation
}

function Assert-ProcessGeneration($Handle, [uint64]$Creation, $Row, [uint32]$Parent, [string]$Executable) {
  Assert-Live $Handle $Creation

  if ([uint32]$Row.ParentProcessId -ne $Parent -or $null -eq $Row.CreationDate) {
    throw 'The retained installed process has unexpected Windows ancestry or no CIM creation time.'
  }

  $observedCreation = ([datetime]$Row.CreationDate).ToUniversalTime().ToFileTimeUtc()

  if ([Math]::Abs($observedCreation - [long]$Creation) -gt [TimeSpan]::TicksPerMillisecond) {
    throw 'The CIM snapshot does not represent the generation held by the process handle.'
  }

  Assert-SamePath ([InstalledWorkerdWindows]::Image($Handle)) $Executable
  Assert-SamePath ([string]$Row.ExecutablePath) $Executable
  Assert-Live $Handle $Creation
}

function Add-Failure($Current, [Exception]$Next) {
  if ($null -eq $Current) {
    return $Next
  }

  return [AggregateException]::new($Current, $Next)
}

function Read-ControlLine {
  $line = [InstalledWorkerdWindows]::ReadControlLine($controlInput)

  if (-not $line.Wait($PhaseTimeoutMs)) {
    throw 'The installed preview observer did not receive the next control message.'
  }

  return $line.GetAwaiter().GetResult()
}

function Write-Record($Record) {
  $controlOutput.WriteLine(($Record | ConvertTo-Json -Depth 6 -Compress))
  $controlOutput.Flush()
}

$appRoot = Read-RunPath $ApplicationDirectory $true
$outputRoot = Read-RunPath (Join-Path $appRoot '.hesperia') $true
$appIdentity = [InstalledWorkerdWindows]::Identity($appRoot)
$outputIdentity = [InstalledWorkerdWindows]::Identity($outputRoot)
$bunPath = Read-RunPath $BunExecutable $false
$cliPath = Read-RunPath $CliScript $false
$workerPath = Read-RunPath $WorkerExecutable $false
$cliArguments = @($bunPath, $cliPath, 'preview', '--port', '0')
$driverHandle = $null
$cliHandle = $null
$workerHandle = $null
$driverCreation = $null
$cliCreation = $null
$workerCreation = $null
$workerId = $null
$workerArguments = $null
$stage = $null
$failure = $null
$workerHeldRecord = $false
$armed = $false

try {
  try {
    $driverHandle = [InstalledWorkerdWindows]::OpenOriginal($DriverProcessId)
    $driverCreation = [InstalledWorkerdWindows]::Creation($driverHandle)
    $cliHandle = [InstalledWorkerdWindows]::OpenOriginal($CliProcessId)
    $cliCreation = [InstalledWorkerdWindows]::Creation($cliHandle)

    if ($cliCreation -lt $driverCreation) {
      throw 'The CLI generation predates the retained test driver.'
    }

    Assert-Live $driverHandle $driverCreation
    Assert-CurrentProcess $cliHandle $cliCreation (Read-ProcessRow $CliProcessId) $DriverProcessId $bunPath $cliArguments
    $startupClock = [Diagnostics.Stopwatch]::StartNew()

    while ($startupClock.ElapsedMilliseconds -lt $StartupTimeoutMs) {
      Assert-Live $driverHandle $driverCreation
      Assert-Live $cliHandle $cliCreation
      $children = @(Get-CimInstance -ClassName Win32_Process -Filter "ParentProcessId=$CliProcessId" -OperationTimeoutSec 5)

      if ($children.Count -gt 1) {
        throw 'The preview CLI has more than one direct child before Workerd staging.'
      }

      if ($children.Count -eq 1) {
        $workerId = [uint32]$children[0].ProcessId

        if ($workerId -eq 0 -or $workerId -eq $CliProcessId -or $workerId -eq $DriverProcessId) {
          throw 'The original preview child has an invalid process identifier.'
        }

        $workerHandle = [InstalledWorkerdWindows]::OpenOriginal($workerId)
        $workerCreation = [InstalledWorkerdWindows]::Creation($workerHandle)

        if ($workerCreation -lt $cliCreation) {
          throw 'The Workerd generation predates the retained CLI.'
        }

        Assert-ProcessGeneration $workerHandle $workerCreation $children[0] $CliProcessId $workerPath
        Assert-Live $driverHandle $driverCreation
        Assert-Live $cliHandle $cliCreation

        $workerHeldRecord = $true

        Write-Record ([ordered]@{
          phase = 'worker-held'
          driverPid = $DriverProcessId
          driverCreation = $driverCreation.ToString()
          cliPid = $CliProcessId
          cliCreation = $cliCreation.ToString()
          workerdPid = $workerId
          workerdCreation = $workerCreation.ToString()
        })

        $arguments = [InstalledWorkerdWindows]::Arguments([string]$children[0].CommandLine)

        if ($arguments.Count -ne 5) {
          throw 'The original Workerd child has an unexpected argument count.'
        }

        $workerArguments = @(
          $workerPath, 'serve', '--control-fd=1',
          '--socket-addr=hesperia-http=127.0.0.1:0', $arguments[4]
        )

        if ([string]::IsNullOrWhiteSpace($arguments[4])) {
          throw 'The original Workerd has no package-stage config argument.'
        }

        Assert-Arguments $arguments $workerArguments
        $stage = Read-Stage $arguments[4]
        Assert-CurrentProcess $workerHandle $workerCreation (Read-ProcessRow $workerId) $CliProcessId $workerPath $workerArguments
        $observedHash = (Get-FileHash -LiteralPath $workerPath -Algorithm SHA256).Hash

        if ($observedHash -ine $WorkerSha256) {
          throw 'The original worker image path does not have the admitted package bytes.'
        }

        Assert-Live $workerHandle $workerCreation
        Assert-Live $cliHandle $cliCreation
        Assert-Live $driverHandle $driverCreation

        Write-Record ([ordered]@{
          phase = 'bound'
          driverPid = $DriverProcessId
          driverCreation = $driverCreation.ToString()
          cliPid = $CliProcessId
          cliCreation = $cliCreation.ToString()
          workerdPid = $workerId
          workerdCreation = $workerCreation.ToString()
          workerdArguments = $workerArguments
          workerdSha256 = $observedHash.ToLowerInvariant()
          applicationId = $appIdentity
          outputDirectoryId = $outputIdentity
          stage = $stage
        })

        break
      }

      Start-Sleep -Milliseconds 100
    }
  } catch {
    $failure = $_.Exception
  }

  if (-not $workerHeldRecord) {
    if ($null -eq $failure) {
      $failure = [TimeoutException]::new(
        'The original direct Workerd child was not bound before readiness expired.')
    }

    try {
      Write-Record ([ordered]@{
        phase = 'refused'
        afterWorkerHeld = $false
        driverPid = $DriverProcessId
        driverCreation = if ($null -ne $driverCreation) { $driverCreation.ToString() } else { $null }
        cliPid = $CliProcessId
        cliCreation = if ($null -ne $cliCreation) { $cliCreation.ToString() } else { $null }
        reason = $failure.Message
      })
    } catch {
      $failure = Add-Failure $failure $_.Exception
    }

    throw $failure
  }

  if ($null -ne $failure) {
    try {
      Write-Record ([ordered]@{
        phase = 'refused'
        afterWorkerHeld = $true
        driverPid = $DriverProcessId
        cliPid = $CliProcessId
        workerdPid = $workerId
        workerdCreation = $workerCreation.ToString()
        reason = $failure.Message
      })
    } catch {
      $failure = Add-Failure $failure $_.Exception
    }

    try {
      $requested = Read-ControlLine

      if ($requested -cne 'join' -and $null -ne $requested) {
        $failure = Add-Failure $failure (
          [InvalidOperationException]::new('The refused observer received an unexpected control record.'))
      }
    } catch {
      $failure = Add-Failure $failure $_.Exception
    }
  } else {
    try {
      $requested = Read-ControlLine

      if ($requested -cne 'arm') {
        throw [InvalidOperationException]::new(
          'The controller did not request the original CLI console isolation check.')
      }
    } catch {
      $failure = $_.Exception
    }

    if ($null -eq $failure) {
      try {
        $currentStage = Read-Stage $stage.configPath

        if ($stage.id -cne $currentStage.id -or $stage.configId -cne $currentStage.configId -or
            $stage.configSha256 -cne $currentStage.configSha256) {
          throw 'The selected Workerd stage was replaced during the installed journey.'
        }

        Assert-Live $cliHandle $cliCreation
        Assert-Live $workerHandle $workerCreation
        $inputMode = [InstalledWorkerdWindows]::ConsoleMode($CliProcessId, [uint32]$PID)
        Assert-Live $cliHandle $cliCreation
        Assert-Live $workerHandle $workerCreation

        Write-Record ([ordered]@{
          phase = 'armed'
          cliPid = $CliProcessId
          workerdPid = $workerId
          workerdCreation = $workerCreation.ToString()
          inputMode = $inputMode
          observerDetached = $true
        })
        $armed = $true
      } catch {
        $failure = $_.Exception
      }
    }

    try {
      $requested = Read-ControlLine

      if ($requested -cne 'join') {
        $failure = Add-Failure $failure (
          [InvalidOperationException]::new('The controller did not request the final join.'))
      }
    } catch {
      $failure = Add-Failure $failure $_.Exception
    }

    if ($null -ne $failure -and -not $armed) {
      try {
        Write-Record ([ordered]@{
          phase = 'refused'
          afterWorkerHeld = $true
          driverPid = $DriverProcessId
          cliPid = $CliProcessId
          workerdPid = $workerId
          workerdCreation = $workerCreation.ToString()
          reason = $failure.Message
        })
      } catch {
        $failure = Add-Failure $failure $_.Exception
      }
    }
  }

  $clock = [Diagnostics.Stopwatch]::StartNew()
  $cliExited = $false
  $cliExitCode = $null
  $workerdExited = $false
  $workerdExitCode = $null
  $stageAbsent = $false
  $stageObservation = if ($null -ne $stage) { 'observed' } else { 'unobserved' }

  try {
    $cliExited = [InstalledWorkerdWindows]::Exited($cliHandle, [uint32]$JoinTimeoutMs)

    if ($cliExited) {
      $cliExitCode = [InstalledWorkerdWindows]::ExitCode($cliHandle)
    }
  } catch {
    $failure = Add-Failure $failure $_.Exception
  }

  $remaining = [uint32][Math]::Max(0, $JoinTimeoutMs - $clock.ElapsedMilliseconds)

  try {
    $workerdExited = [InstalledWorkerdWindows]::Exited($workerHandle, $remaining)

    if ($workerdExited) {
      $workerdExitCode = [InstalledWorkerdWindows]::ExitCode($workerHandle)
    }
  } catch {
    $failure = Add-Failure $failure $_.Exception
  }

  if ($null -ne $stage) {
    try {
      Assert-OriginalDirectories
      $stageAbsent = [InstalledWorkerdWindows]::PathAbsent($stage.path)
      Assert-OriginalDirectories
    } catch {
      $failure = Add-Failure $failure $_.Exception
    }
  }

  try {
    Write-Record ([ordered]@{
      phase = 'observed-retirement'
      workerHeld = $true
      armed = $armed
      cliExited = $cliExited
      cliExitCode = $cliExitCode
      workerdExited = $workerdExited
      workerdExitCode = $workerdExitCode
      stageObserved = ($null -ne $stage)
      stageObservation = $stageObservation
      stageAbsent = $stageAbsent
      verificationRefused = ($null -ne $failure)
    })
  } catch {
    $failure = Add-Failure $failure $_.Exception
  }

  if ($null -eq $failure -and
      -not ($armed -and $cliExited -and $cliExitCode -eq 0 -and $workerdExited -and $stageAbsent)) {
    $failure = [InvalidOperationException]::new(
      'The original installed console handoff or process and stage retirement remains unproved.')
  }

  if ($null -ne $failure) {
    throw $failure
  }
} finally {
  foreach ($handle in @($workerHandle, $cliHandle, $driverHandle)) {
    if ($null -ne $handle) {
      $handle.Dispose()
    }
  }
}
