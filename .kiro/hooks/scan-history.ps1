# Scans the full git history (all commits, all branches) for likely secrets, using the same
# patterns as scan-secrets.ps1. Reports pattern names, counts and commit ids only, never values.
# Also lists any committed file whose path looks like an env file, database, key or secret folder.
# Exit 2 on findings, else 0. Used for the public-repo checklist (task P9.7).
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $root
$patterns = [ordered]@{
  'Twilio Account SID'    = '\bAC[0-9a-f]{32}\b'
  'Twilio API key SID'    = '\bSK[0-9a-f]{32}\b'
  'Twilio auth token'     = '(?i)auth_?token\s*[=:]\s*["'']?[0-9a-f]{32}\b'
  'OpenAI-style key'      = '\bsk-[A-Za-z0-9_-]{20,}'
  'Anthropic key'         = '\bsk-ant-[A-Za-z0-9_-]{20,}'
  'Google API key'        = '\bAIza[0-9A-Za-z_-]{35}\b'
  'AWS access key'        = '\bAKIA[0-9A-Z]{16}\b'
  'Private key block'     = '-----BEGIN [A-Z ]*PRIVATE KEY-----'
  'US-style phone number' = '\+1[2-9]\d{9}\b'
}
$commits = @(git rev-list --all)
$findings = @()
$addedLines = 0
foreach ($c in $commits) {
  # Only lines added in this commit, excluding the lockfile and this scanner's own patterns.
  $diff = (git show --no-color --format= $c -- . ':(exclude)package-lock.json' ':(exclude).kiro/hooks/scan-secrets.ps1' ':(exclude).kiro/hooks/scan-history.ps1' 2>$null) -join "`n"
  $addedList = @($diff -split "`n" | Where-Object { $_.StartsWith('+') -and -not $_.StartsWith('+++') })
  $addedLines += $addedList.Count
  $added = $addedList -join "`n"
  foreach ($name in $patterns.Keys) {
    $hits = @([regex]::Matches($added, $patterns[$name]))
    if ($name -eq 'US-style phone number') { $hits = @($hits | Where-Object { $_.Value -notmatch '^\+1\d{3}55501\d{2}$' }) }
    if ($hits.Count -gt 0) { $findings += "$name x$($hits.Count) in commit $($c.Substring(0, 7))" }
  }
}
$files = @(git log --all --name-only --pretty=format: | Where-Object { $_ -ne '' } | Sort-Object -Unique)
$risky = @($files | Where-Object { $_ -match '(^|/)\.env($|\.)' -and $_ -ne '.env.example' -or $_ -match '\.(sqlite|db|pem|key)$|(^|/)(secrets|credentials)/' })
Write-Output "commits scanned: $($commits.Count)"
Write-Output "added lines scanned: $addedLines"
Write-Output "files ever committed: $($files.Count)"
if ($risky.Count -gt 0) { $findings += "risky file paths: $($risky -join ', ')" }
if ($findings.Count -gt 0) {
  Write-Output ("findings (values not shown):`n" + ($findings -join "`n"))
  exit 2
}
Write-Output 'no findings'
exit 0
