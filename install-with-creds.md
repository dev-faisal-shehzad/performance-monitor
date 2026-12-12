# Install with Credentials

## macOS / Linux

```bash
source /Users/mac/Projects/performance-monitor/.creds && \
curl -fsSL https://github.com/dev-faisal-shehzad/performance-monitor/releases/latest/download/install.sh | \
  GUARDIAN_INGEST_URL=$GUARDIAN_INGEST_URL \
  GUARDIAN_TOKEN=$GUARDIAN_TOKEN \
  SUPABASE_URL=$SUPABASE_URL \
  SUPABASE_ANON_KEY=$SUPABASE_ANON_KEY \
  bash
```

## Windows (PowerShell)

```powershell
Get-Content "$env:USERPROFILE\Projects\performance-monitor\.creds" | ForEach-Object {
  if ($_ -match '^(.+?)=(.+)$') { Set-Item "env:$($matches[1])" $matches[2] }
}
irm https://github.com/dev-faisal-shehzad/performance-monitor/releases/latest/download/install.ps1 | iex
```

## Update existing install

```bash
pm update
```

## After install — grant macOS permissions

```bash
pm grant
```

## Check status

```bash
pm status
```
