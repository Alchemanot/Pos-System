@rem Double-click to put the POS demo online. Runs start-demo.ps1; this run only skips the script-signing check.
@powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-demo.ps1"
@rem Keep the window open so an error stays readable.
@pause
