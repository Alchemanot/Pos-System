# Starts the demo so others can try it: database, POS server, then a free Cloudflare quick tunnel.
# The public link changes on every start. Close this window to take the demo offline.
$ErrorActionPreference = 'Stop' # stop on the first error
$root = $PSScriptRoot # project folder
$bin = 'C:\Program Files\PostgreSQL\18\bin' # PostgreSQL 18 tools
$data = Join-Path $root 'db\.pgdata' # the demo database cluster
$cloudflared = 'C:\Program Files (x86)\cloudflared\cloudflared.exe' # installed with winget
$port = 3000 # POS server port, as in api\.env
$tunnelLog = Join-Path $env:TEMP 'pos-demo-tunnel.log' # cloudflared writes its link here

if (-not (Test-Path $data)) { throw 'no database yet: run db\run.ps1, then npm run seed in api\' } # first-time setup is separate
& "$bin\pg_isready.exe" -h localhost -p 5433 -q # is the database up?
if ($LASTEXITCODE) { # not running: start it
    Write-Host 'Starting the database...' # progress
    Start-Process "$bin\pg_ctl.exe" -WindowStyle Hidden -ArgumentList @('-D', "`"$data`"", '-l', "`"$root\db\.pg.log`"", '-o', '"-p 5433 -c listen_addresses=localhost"', 'start') # detached, as in db\run.ps1
    $tries = 0 # wait up to 30 seconds
    do { Start-Sleep -Milliseconds 500; & "$bin\pg_isready.exe" -h localhost -p 5433 -q } while ($LASTEXITCODE -and ++$tries -lt 60) # poll until ready
    if ($LASTEXITCODE) { throw 'database did not start, see db\.pg.log' } # give up with a pointer to the log
}

$up = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue # is the POS server already running?
if (-not $up) { # not running: start it in its own minimized window, so its log stays visible
    Write-Host 'Starting the POS server...' # progress
    Start-Process 'C:\Program Files\nodejs\node.exe' -WorkingDirectory (Join-Path $root 'api') -WindowStyle Minimized -ArgumentList @('--env-file-if-exists=.env', 'src/server.js') # same as npm start
}

Write-Host 'Opening the Cloudflare tunnel...' # progress
Remove-Item $tunnelLog -ErrorAction SilentlyContinue # forget the last run's link
$tunnel = Start-Process $cloudflared -NoNewWindow -PassThru -RedirectStandardError $tunnelLog -ArgumentList @('tunnel', '--no-autoupdate', '--url', "http://localhost:$port") # cloudflared logs to stderr
$url = $null # the public link, once known
for ($i = 0; $i -lt 60 -and -not $url; $i++) { # wait up to 30 seconds
    Start-Sleep -Milliseconds 500 # give cloudflared time
    $m = Select-String -Path $tunnelLog -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -ErrorAction SilentlyContinue | Select-Object -First 1 # look for the link
    if ($m) { $url = $m.Matches[0].Value } # found it
}
if (-not $url) { Stop-Process -Id $tunnel.Id -ErrorAction SilentlyContinue; throw "no tunnel link, see $tunnelLog" } # cloudflared failed

Write-Host 'Waiting for the link to go live...' # a new name takes a few seconds to reach DNS
for ($i = 0; $i -lt 30; $i++) { # wait up to about 90 seconds
    Clear-DnsClientCache # a lookup made too early is cached as "not found"
    try { Invoke-WebRequest "$url/staff" -UseBasicParsing -TimeoutSec 5 | Out-Null; break } catch { Start-Sleep -Seconds 3 } # live once the staff list answers
}
Set-Clipboard $url # ready to paste into a chat
Write-Host '' # blank line
Write-Host "POS demo is live: $url" -ForegroundColor Green # the link
Write-Host 'The link is copied. Demo PINs: waiter 1111, manager 2222, cashier 3333.' # how to sign in
Write-Host 'Keep this window open. Closing it takes the demo offline.' # how to stop
Start-Process $url # open it in the default browser
Wait-Process -Id $tunnel.Id # stay open while the tunnel runs
