# Recreate the pos_test database from schema.sql and run test.sql.
# Uses a private throwaway cluster in db\.pgdata on port 5433 (trust auth, localhost only), separate from the installed service on 5432.
$ErrorActionPreference = 'Stop' # stop on the first PowerShell error
$bin  = 'C:\Program Files\PostgreSQL\18\bin' # PostgreSQL 18 tools
$data = Join-Path $PSScriptRoot '.pgdata' # cluster data folder
$log  = Join-Path $PSScriptRoot '.pg.log' # server log
$port = 5433 # test port

if (-not (Test-Path $data)) { # first run: create the cluster
    & "$bin\initdb.exe" -D $data -U postgres -A trust -E UTF8 --locale=C | Out-Null # superuser postgres, no password
    if ($LASTEXITCODE) { throw 'initdb failed' } # stop if it failed
}
& "$bin\pg_isready.exe" -h localhost -p $port -q # is the server up?
if ($LASTEXITCODE) { # not running: start it
    # Detached, because on Windows the server inherits pg_ctl's output handles and would block this script.
    Start-Process "$bin\pg_ctl.exe" -WindowStyle Hidden -ArgumentList @('-D', "`"$data`"", '-l', "`"$log`"", '-o', "`"-p $port -c listen_addresses=localhost`"", 'start') # start in the background
    $tries = 0 # wait up to 30 seconds
    do { Start-Sleep -Milliseconds 500; & "$bin\pg_isready.exe" -h localhost -p $port -q } while ($LASTEXITCODE -and ++$tries -lt 60) # poll until ready
    if ($LASTEXITCODE) { throw "server did not start, see $log" } # give up with a pointer to the log
}

$psql = @('-h', 'localhost', '-p', "$port", '-U', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1') # common psql options
& "$bin\psql.exe" @psql -d postgres -c 'drop database if exists pos_test' -c 'create database pos_test' # fresh database
if ($LASTEXITCODE) { throw 'could not recreate pos_test' } # stop if it failed
& "$bin\psql.exe" @psql -d pos_test --single-transaction -f (Join-Path $PSScriptRoot 'schema.sql') # create the tables
if ($LASTEXITCODE) { throw 'schema.sql failed' } # stop if it failed
& "$bin\psql.exe" @psql -d pos_test -f (Join-Path $PSScriptRoot 'test.sql') # run the self-check
if ($LASTEXITCODE) { throw 'test.sql failed' } # stop if a check failed
