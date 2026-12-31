# Scans workspace text files for likely secrets. Exit 2 with findings on stderr, else exit 0.
# Supplements review; it does not replace a dedicated scanner (planned for Phase 1 gate).
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$patterns = @{
  'Twilio Account SID'   = '\bAC[0-9a-f]{32}\b'
  'Twilio API key SID'   = '\bSK[0-9a-f]{32}\b'
  'Twilio auth token'    = '(?i)auth_?token\s*[=:]\s*["'']?[0-9a-f]{32}\b'
  'OpenAI-style key'     = '\bsk-[A-Za-z0-9_-]{20,}'
  'Anthropic key'        = '\bsk-ant-[A-Za-z0-9_-]{20,}'
  'Google API key'       = '\bAIza[0-9A-Za-z_-]{35}\b'
  'AWS access key'       = '\bAKIA[0-9A-Z]{16}\b'
  'Private key block'    = '-----BEGIN [A-Z ]*PRIVATE KEY-----'
  'US-style phone number'= '\+1[2-9]\d{9}\b'
  'Database URL with password' = '(?i)\bpostgres(ql)?://[^:@\s/"'']+:[^@\s"'']+@[^\s"''/]+'
}
# Both path separators, so the scan behaves the same on Windows and on Linux CI runners.
$skipDirs = '[\\/](node_modules|\.git|dist|build|coverage)[\\/]'
$skipFiles = 'scan-secrets\.ps1$|package-lock\.json$'
# The root .env is where local secrets belong (decision 0014). It is skipped only while git
# ignores it and does not track it; if git cannot tell, or .env is tracked, it is scanned.
$envFile = Join-Path $root '.env'
$skipEnv = $false
if (Test-Path -LiteralPath $envFile) {
  Push-Location $root
  try {
    & git check-ignore -q -- .env 2>$null
    $ignored = ($LASTEXITCODE -eq 0)
    $tracked = [string]::IsNullOrWhiteSpace((& git ls-files -- .env 2>$null)) -eq $false
    $skipEnv = $ignored -and -not $tracked -and ($LASTEXITCODE -eq 0)
  } catch {
    $skipEnv = $false
  } finally {
    Pop-Location
  }
}
$findings = @()
Get-ChildItem -Path $root -Recurse -File -Force -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -notmatch $skipDirs -and $_.FullName -notmatch $skipFiles -and -not ($skipEnv -and $_.FullName -eq $envFile) -and $_.Length -lt 2MB -and $_.Extension -notin '.png','.jpg','.gif','.zip','.db','.sqlite' } |
  ForEach-Object {
    $file = $_
    $text = Get-Content -LiteralPath $file.FullName -Raw -ErrorAction SilentlyContinue
    if (-not $text) { return }
    foreach ($name in $patterns.Keys) {
      $hits = [regex]::Matches($text, $patterns[$name])
      if ($name -eq 'US-style phone number') {
        # Numbers in the reserved fictional range 555-0100 to 555-0199 are allowed in fixtures.
        $hits = @($hits | Where-Object { $_.Value -notmatch '^\+1\d{3}55501\d{2}$' })
      }
      if ($name -eq 'Database URL with password') {
        # Allowed: reserved .invalid hosts in fixtures, and the local Docker test database's
        # test-only password (docker-compose.test.yml, G12).
        $hits = @($hits | Where-Object { $_.Value -notmatch '@[^/:]+\.invalid(:\d+)?$' -and $_.Value -notmatch ':crisisline-test-only@127\.0\.0\.1(:\d+)?$' })
      }
      if ($hits.Count -gt 0) {
        # Report file and pattern name only, never the matched value.
        $findings += "$name in $($file.FullName.Substring($root.Length + 1))"
      }
    }
  }
if ($findings.Count -gt 0) {
  [Console]::Error.WriteLine("Possible secrets found (values not shown):`n" + ($findings -join "`n"))
  exit 2
}
exit 0
