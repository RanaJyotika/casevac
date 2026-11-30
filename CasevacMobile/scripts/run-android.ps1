# One command to build + run CasevacMobile on every connected Android device
# (emulator and/or phone over Wi-Fi).
#
#   npm run go                      -> emulator / already-connected phone
#   npm run go -- 192.168.1.20:5555 -> also connect a Wi-Fi phone first
#
param([string]$Phone)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
# Some shells set this, which stops cmd from finding android\gradlew.bat.
Remove-Item Env:NoDefaultCurrentDirectoryInExePath -ErrorAction SilentlyContinue

# Build with Android Studio's bundled JDK (Oracle JDK 17 on this PC crashes Gradle).
$jbr = 'C:\Program Files\Android\Android Studio\jbr'
if (Test-Path "$jbr\bin\java.exe") {
  $env:JAVA_HOME = $jbr
  $env:Path = "$jbr\bin;$env:Path"
}

# 1. Connect the Wi-Fi phone if an address was given.
if ($Phone) {
  Write-Host "Connecting to $Phone ..." -ForegroundColor Cyan
  adb connect $Phone
}

# 2. Make sure at least one device is online.
$devices = adb devices | Select-String "\tdevice$"
if (-not $devices) {
  Write-Host "No device found. Start the emulator in Android Studio, or pass the phone's IP:port." -ForegroundColor Red
  exit 1
}
Write-Host "Devices:" -ForegroundColor Cyan
$devices | ForEach-Object { Write-Host "  $_" }

# 3. Kill stale Gradle daemons (prevents the 'daemon disappeared' crash).
Push-Location android
.\gradlew.bat --stop | Out-Null
Pop-Location

# 4. Start Metro in its own window if it is not already running.
$metro = Get-NetTCPConnection -LocalPort 8081 -State Listen -ErrorAction SilentlyContinue
if (-not $metro) {
  Write-Host "Starting Metro in a new window..." -ForegroundColor Cyan
  Start-Process powershell -ArgumentList '-NoExit', '-Command', "cd '$root'; npx react-native start"
  Start-Sleep -Seconds 3
} else {
  Write-Host "Metro already running on 8081 - reusing it." -ForegroundColor Cyan
}

# 5. Build and install on all connected devices.
npx react-native run-android --no-packager --active-arch-only
exit $LASTEXITCODE
