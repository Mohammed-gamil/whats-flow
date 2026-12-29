; Custom branded NSIS installer experience for Whats-Flow (Quart)
; Warm Alabaster onboarding copy + smooth live progress + clear component details.

!define MUI_INSTFILESPAGE_PROGRESSBAR smooth
ShowInstDetails show

; Welcome page onboarding copy
!define MUI_WELCOMEPAGE_TITLE "Welcome to Whats-Flow (Quart)"
!define MUI_WELCOMEPAGE_TEXT "Whats-Flow is a 100% self-contained desktop engine for WhatsApp bulk outreach, smart anti-ban pacing, and lead response tracking.$\r$\n$\r$\nWhat will be installed:$\r$\n  • Desktop App & Embedded Local Server$\r$\n  • Built-in WhatsApp Gateway (Baileys)$\r$\n  • Local SQLite Database (data stays on your PC)$\r$\n$\r$\nNo Node.js, Python, or external browser is required.$\r$\nClick Next to choose your install location."

; Finish page copy
!define MUI_FINISHPAGE_TITLE "Whats-Flow is Ready"
!define MUI_FINISHPAGE_TEXT "Setup has finished installing Whats-Flow (Quart) on your computer.$\r$\n$\r$\nOn first launch, you can pick your Warm Alabaster or Matte Charcoal theme and link your WhatsApp number by scanning the QR code."
!define MUI_FINISHPAGE_RUN_TEXT "Launch Whats-Flow (Quart)"

; Automatically close any running Whats-Flow executable (and its child processes)
; without ever matching the installer EXE itself or showing a false-positive Retry dialog.
!macro _wfKillRunning
  DetailPrint "Closing any running Whats-Flow processes..."
  nsExec::ExecToStack 'cmd.exe /C taskkill /F /T /IM whats-flow.exe 2>NUL & taskkill /F /T /IM "Whats-Flow.exe" 2>NUL & exit /B 0'
  Pop $0
  Pop $1
  Sleep 800
!macroend

; Override electron-builder's default CHECK_APP_RUNNING so it never false-positives
; on the installer EXE filename (Whats-Flow-*-Setup.exe) or blocks clean upgrades.
!macro customCheckAppRunning
  !insertmacro _wfKillRunning
!macroend

!macro customUnInit
  !insertmacro _wfKillRunning
!macroend

; Branded component status messages displayed during installation
!macro customInstall
  !insertmacro _wfKillRunning
  DetailPrint "Setting up Whats-Flow (Quart) runtime components..."
  DetailPrint "Installed: Desktop interface & Warm Alabaster theme assets"
  DetailPrint "Installed: Embedded Node API server & local SQLite engine"
  DetailPrint "Installed: Integrated OpenWA / Baileys WhatsApp gateway"
  DetailPrint "Configured: Per-user install directory (no Admin UAC required)"
!macroend

!macro customUnInstall
  DetailPrint "Removing Whats-Flow (Quart) application files..."
  DetailPrint "Your local campaign data in AppData is preserved."
!macroend
