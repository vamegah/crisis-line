# Public repository checklist (task P9.7)

Checked 2026-12-29 on branch `feat/phase-9-submission`.

| Item | Result | How checked |
|---|---|---|
| Repository is public | Yes | `gh repo view vamegah/crisis-line --json visibility` returned `PUBLIC` |
| License visible and standard | Fixed in this branch | The `LICENSE` warranty paragraph was cut short, so GitHub detected "Other". Restored the full standard MIT text. Re-check GitHub's license badge after merge |
| README with setup and status | Yes | `README.md` rewritten; setup in `docs/operations/local-setup.md` |
| `.env.example` placeholders only | Yes | Every value is empty, a default, or an obvious placeholder (`replace-with-...`, `your-public-host.example.com`) |
| Secrets in the working tree | None | `.kiro/hooks/scan-secrets.ps1` exit 0 |
| Secrets in git history | None | `.kiro/hooks/scan-history.ps1`: 17 commits, 16,356 added lines scanned, no findings, exit 0 |
| Env files, databases, keys ever committed | None | Same script: path check over all 157 files ever committed |
| Real phone numbers in fixtures | None | Both scans allow only the reserved fictional range 555-0100 to 555-0199 |
| Real people, companies or incidents in content | None known | All content marked fictional (`"fictional": true` required by the scenario schema); names are invented |
| English-language materials | Yes | All docs and UI in English |

Limits: the scans use pattern matching. They do not replace a dedicated scanner such as gitleaks, which is not installed.
