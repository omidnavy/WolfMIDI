@echo off
setlocal EnableExtensions
cd /d "%~dp0"

echo ================================================
echo  WolfMIDI - All-in-one Windows release build
echo ================================================

where node >nul 2>nul || (echo ERROR: Node.js 22+ is required. Install the Node.js 22 LTS release.& exit /b 1)
where npm >nul 2>nul || (echo ERROR: npm is required. Reinstall Node.js with npm included.& exit /b 1)

rem rustup normally installs cargo.exe under %%USERPROFILE%%\.cargo\bin.
rem Some Windows terminals do not refresh PATH after Rust is installed.
if not defined CARGO_HOME set "CARGO_HOME=%USERPROFILE%\.cargo"
if exist "%CARGO_HOME%\bin\cargo.exe" set "PATH=%CARGO_HOME%\bin;%PATH%"

where cargo >nul 2>nul
if errorlevel 1 (
  echo.
  echo ERROR: Rust/Cargo was not found.
  echo.
  echo Install Rust using the official rustup installer:
  echo   https://rustup.rs/
  echo During installation, choose the MSVC toolchain when prompted.
  echo Then close this window, open a NEW terminal, and run this script again.
  echo.
  echo If Rust is already installed, add this directory to PATH:
  echo   %CARGO_HOME%\bin
  exit /b 1
)

where rustup >nul 2>nul
if errorlevel 1 (
  echo ERROR: rustup was not found. Install Rust through https://rustup.rs/.
  exit /b 1
)

rem Ensure the Windows MSVC Rust target exists for the active toolchain.
rustup target list --installed | findstr /i /x "x86_64-pc-windows-msvc" >nul
if errorlevel 1 (
  echo Installing Rust target x86_64-pc-windows-msvc...
  rustup target add x86_64-pc-windows-msvc || exit /b 1
)

for /f "tokens=1 delims=v" %%V in ('node --version') do set NODE_VERSION=%%V
for /f "tokens=1 delims=." %%V in ("%NODE_VERSION%") do set NODE_MAJOR=%%V
if %NODE_MAJOR% LSS 22 (echo ERROR: Node.js 22 or newer is required. Found %NODE_VERSION%.& exit /b 1)

where cl >nul 2>nul
if errorlevel 1 (
  echo.
  echo ERROR: Microsoft C++ Build Tools were not found on PATH.
  echo Install Visual Studio 2022 Build Tools with the "Desktop development with C++" workload,
  echo including the MSVC v143 toolset and a Windows 10/11 SDK.
  echo Then run this script from "x64 Native Tools Command Prompt for VS 2022".
  echo.
  exit /b 1
)

echo [1/15] Installing locked Node dependencies...
call npm ci || exit /b 1

cargo tauri --version >nul 2>nul
if errorlevel 1 (
  echo Tauri CLI not found. Installing Tauri CLI v2...
  cargo install tauri-cli --version "^2" --locked || exit /b 1
)

echo [2/15] Checking bundled plugins...
call npm run check:plugins || exit /b 1

echo [3/15] Checking Hue Manual IP edit protection...
call npm run check:hue-manual-ip-guard || exit /b 1

echo [4/15] Checking repeated MIDI value-pair behavior...
call npm run check:midi-value-pair || exit /b 1

echo [5/15] Checking instant MIDI keyboard-burst path...
call npm run check:midi-key-batch || exit /b 1

echo [6/15] Checking MIDI keyboard output modes and Alt+Tab...
call npm run check:midi-key-output-modes || exit /b 1

echo [7/15] Checking unified Bindings workspace...
call npm run check:bindings-workspace || exit /b 1

echo [8/15] Checking MIDI editor persistence, autosave, layout, and repeat behavior...
call npm run check:midi-editor-robustness || exit /b 1

echo [9/15] Checking architecture rules...
call npm run check:architecture || exit /b 1

echo [10/15] Resolving Rust dependencies and refreshing Cargo.lock...
cargo metadata --manifest-path src-tauri\Cargo.toml --format-version 1 >nul || exit /b 1
findstr /c:"rhai" src-tauri\Cargo.lock >nul
if errorlevel 1 (echo ERROR: Cargo.lock does not contain the embedded Rhai dependency after resolution.& exit /b 1)

echo [11/15] Formatting Rust source...
cargo fmt --manifest-path src-tauri\Cargo.toml --all || exit /b 1

echo [12/15] Verifying Rust formatting...
cargo fmt --manifest-path src-tauri\Cargo.toml --all -- --check || exit /b 1

echo [13/15] Running Rust tests...
cargo test --manifest-path src-tauri\Cargo.toml || exit /b 1

echo [14/15] Running Windows desktop end-to-end tests...
call npm test || exit /b 1

echo [15/15] Building the unified Windows NSIS installer...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\virtual-audio\Build-VirtualAudio.ps1" -Configuration Release
if errorlevel 1 goto :error

cargo tauri build --bundles nsis || exit /b 1

echo.
echo ALL-IN-ONE BUILD COMPLETE. The single Wolf feature set is included in this installer.
echo Installer artifacts are under src-tauri\target\release\bundle\nsis\
exit /b 0
