# Installs 2to2 on Windows:
#
#   irm https://get.2to2.ai/install.ps1 | iex
#   & ([scriptblock]::Create((irm https://get.2to2.ai/install.ps1))) 1.2.3      (a given version instead of the latest)
#
# The binary goes to %USERPROFILE%\.2to2\bin\2to2.exe; no administrator rights are needed. The version comes from the
# argument, else from TWOTOTWO_VERSION, else it is the latest one in the release manifest. TWOTOTWO_DIST_URL replaces
# the address the manifest is read from (https://get.2to2.ai).
#
# What it does: reads the manifest, and when 2to2.exe already is that version, stops there. Otherwise it downloads the
# binary next to the installed one, checks its SHA-256 against the manifest and that it runs, and only then moves it
# into place; any failure leaves an installed 2to2 as it was. A running 2to2.exe is renamed to 2to2.exe.old to make
# room (2to2 removes it on its next start). The folder is added to the user PATH once, and to this window's PATH.
#
# Runs on Windows PowerShell 5.1 and PowerShell 7. It is meant to be piped into Invoke-Expression, so it writes no
# script to disk, never calls exit (that would close the window) and keeps its functions and settings to itself.

param([string]$Version = $env:TWOTOTWO_VERSION)

& {
    param([string]$RequestedVersion)

    $ErrorActionPreference = 'Stop'
    $DefaultDistUrl = 'https://get.2to2.ai'
    $Platform = 'windows-x64'

    # The innermost message of an error: .NET calls wrap the useful one ("(404) Not Found") in "Exception calling ...".
    function Get-ErrorText($ErrorRecord) {
        $exception = $ErrorRecord.Exception
        while ($exception.InnerException) { $exception = $exception.InnerException }
        return $exception.Message
    }

    function Get-InstalledVersion([string]$Exe) {
        if (-not (Test-Path -LiteralPath $Exe)) { return $null }
        # Windows PowerShell turns a native program's stderr into errors, which must not stop the script here.
        $ErrorActionPreference = 'Continue'
        try {
            $output = & $Exe --version 2>$null
            if ($LASTEXITCODE -ne 0) { return $null }
            return ([string]($output | Select-Object -First 1)).Trim()
        } catch {
            return $null
        }
    }

    function Get-Manifest([string]$Url) {
        $client = New-Object System.Net.WebClient
        $client.Encoding = [System.Text.Encoding]::UTF8
        try {
            $text = $client.DownloadString($Url)
        } catch {
            throw "cannot read ${Url}: $(Get-ErrorText $_)"
        } finally {
            $client.Dispose()
        }
        try {
            return $text | ConvertFrom-Json
        } catch {
            throw "$Url is not JSON."
        }
    }

    # Downloads with a progress bar; a 100 MB binary is too big to fetch in silence.
    function Save-Download([string]$Url, [string]$Path, [string]$Activity) {
        $request = [System.Net.WebRequest]::Create($Url)
        $request.UserAgent = '2to2-installer'
        $response = $request.GetResponse()
        $total = $response.ContentLength
        $in = $response.GetResponseStream()
        $out = [System.IO.File]::Create($Path)
        try {
            $buffer = New-Object byte[] 262144
            $received = [long]0
            $shown = -1
            while (($read = $in.Read($buffer, 0, $buffer.Length)) -gt 0) {
                $out.Write($buffer, 0, $read)
                $received += $read
                if ($total -gt 0) {
                    $percent = [int][Math]::Floor($received * 100 / $total)
                    if ($percent -ne $shown) {
                        $status = '{0}% ({1:N1} of {2:N1} MB)' -f $percent, ($received / 1MB), ($total / 1MB)
                        Write-Progress -Activity $Activity -Status $status -PercentComplete $percent
                        $shown = $percent
                    }
                }
            }
        } finally {
            $out.Dispose()
            $in.Dispose()
            $response.Dispose()
            Write-Progress -Activity $Activity -Completed
        }
        if ($total -gt 0 -and $received -ne $total) { throw "the download stopped after $received of $total bytes." }
    }

    # Puts the checked download in place of 2to2.exe, which may be running: a running .exe can be renamed but not
    # overwritten, so the installed one steps aside as 2to2.exe.old first and gets its name back if the move fails.
    function Install-Binary([string]$Download, [string]$Exe) {
        $old = "$Exe.old"
        Remove-Item -LiteralPath $old -Force -ErrorAction SilentlyContinue
        if (Test-Path -LiteralPath $Exe) { Rename-Item -LiteralPath $Exe -NewName (Split-Path -Leaf $old) }
        try {
            Move-Item -LiteralPath $Download -Destination $Exe
        } catch {
            if (Test-Path -LiteralPath $old) { Rename-Item -LiteralPath $old -NewName (Split-Path -Leaf $Exe) }
            throw
        }
        Remove-Item -LiteralPath $old -Force -ErrorAction SilentlyContinue
    }

    function Test-PathEntry([string]$PathValue, [string]$Folder) {
        foreach ($entry in ($PathValue -split ';')) {
            if ($entry -and $entry.TrimEnd('\') -ieq $Folder.TrimEnd('\')) { return $true }
        }
        return $false
    }

    # Adds the folder to the user PATH once. The value is edited in the registry as stored, entries like
    # %USERPROFILE%... unexpanded and its kind kept: [Environment]::SetEnvironmentVariable would rewrite the whole
    # PATH expanded, as a plain string. Its call with no value only tells running programs (Explorer) that the
    # environment changed, so terminals opened from now on see the new PATH.
    function Add-ToUserPath([string]$Folder) {
        $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
        try {
            $stored = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            if (Test-PathEntry ([Environment]::ExpandEnvironmentVariables($stored)) $Folder) { return $false }
            $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
            if ($stored -and $key.GetValueKind('Path') -eq [Microsoft.Win32.RegistryValueKind]::String) {
                $kind = [Microsoft.Win32.RegistryValueKind]::String
            }
            $entries = @($stored -split ';' | Where-Object { $_ }) + $Folder
            $key.SetValue('Path', ($entries -join ';'), $kind)
        } finally {
            $key.Dispose()
        }
        # [NullString]::Value, not $null: PowerShell turns $null into '' for a string parameter, which would create
        # an empty variable instead of deleting a missing one.
        [Environment]::SetEnvironmentVariable('TWOTOTWO_INSTALLER', [NullString]::Value, 'User')
        return $true
    }

    # The user PATH gets the folder once; this window's PATH too, so 2to2 runs here right away.
    function Add-ToPath([string]$Folder) {
        $addedForUser = Add-ToUserPath $Folder
        $inSession = Test-PathEntry $env:Path $Folder
        if (-not $inSession) { $env:Path = "$($env:Path.TrimEnd(';'));$Folder" }

        if ($addedForUser) {
            Write-Host "Added $Folder to your user PATH."
            Write-Host '2to2 works in this PowerShell window now; open a new terminal for it to work anywhere else.'
        } else {
            Write-Host 'Run 2to2 --help to start.'
        }
    }

    function Install-TwoToTwo([string]$RequestedVersion) {
        if ([Environment]::OSVersion.Platform -ne 'Win32NT') {
            throw 'this script is for Windows. On macOS and Linux run: curl -fsSL https://get.2to2.ai/install.sh | sh'
        }
        if (-not [Environment]::Is64BitOperatingSystem) { throw '2to2 is not released for 32-bit Windows.' }
        if (-not $env:USERPROFILE) { throw 'USERPROFILE is not set.' }

        # Windows PowerShell may offer only TLS 1.0 by default, which the download servers refuse.
        if ($PSVersionTable.PSEdition -ne 'Core') {
            [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
        }

        $installDir = Join-Path $env:USERPROFILE '.2to2\bin'
        $exe = Join-Path $installDir '2to2.exe'
        $distUrl = $env:TWOTOTWO_DIST_URL
        if (-not $distUrl) { $distUrl = $DefaultDistUrl }
        $distUrl = $distUrl.TrimEnd('/')

        $manifest = Get-Manifest "$distUrl/manifest.json"
        $version = if ($RequestedVersion) { $RequestedVersion.TrimStart('v') } else { [string]$manifest.latest }
        if (-not $version) { throw "$distUrl/manifest.json names no latest version." }
        $release = $null
        $versionEntry = $manifest.versions.PSObject.Properties[$version]
        if ($versionEntry) { $release = $versionEntry.Value.PSObject.Properties[$Platform] }
        if (-not $release -or -not $release.Value.url -or -not $release.Value.sha256) {
            throw "the release manifest has no 2to2 $version for $Platform."
        }
        $url = [string]$release.Value.url
        $expected = ([string]$release.Value.sha256).ToLowerInvariant()

        $installed = Get-InstalledVersion $exe
        if ($installed -eq $version) {
            Write-Host "2to2 $version is already installed in $installDir."
            Add-ToPath $installDir
            return
        }
        $unchanged = if ($installed) { " 2to2 $installed is unchanged." } else { '' }

        New-Item -ItemType Directory -Force -Path $installDir | Out-Null
        $download = Join-Path $installDir ".2to2.$PID.download.exe"
        try {
            Write-Host "Downloading 2to2 $version for $Platform..."
            try {
                Save-Download $url $download "Downloading 2to2 $version"
            } catch {
                throw "the download from $url failed: $(Get-ErrorText $_)$unchanged"
            }
            $actual = (Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($actual -ne $expected) {
                throw "the download's SHA-256 is $actual, the release lists $expected.$unchanged"
            }
            if ((Get-InstalledVersion $download) -ne $version) {
                throw "the downloaded 2to2 does not run on this system.$unchanged"
            }
            Install-Binary $download $exe
        } finally {
            Remove-Item -LiteralPath $download -Force -ErrorAction SilentlyContinue
        }

        if ($installed) {
            Write-Host "2to2 updated from $installed to $version in $installDir."
        } else {
            Write-Host "2to2 $version installed in $installDir."
        }
        Add-ToPath $installDir
    }

    try {
        Install-TwoToTwo $RequestedVersion
    } catch {
        $Host.UI.WriteErrorLine("2to2 was not installed: $($_.Exception.Message)")
    }
} $Version
