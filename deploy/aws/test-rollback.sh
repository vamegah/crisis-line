#!/bin/bash
# Offline test of server-deploy.sh rollback (run in a throwaway container, never on the server):
#   docker run --rm -v "$PWD/deploy/aws:/t:ro" bash:5 bash /t/test-rollback.sh
# Fakes `docker`, `aws`, `mountpoint` and `sleep`. The app "starts" only when its env file
# has no BAD=1 line. Scenario: the running version has good settings; the new deploy (same
# image) brings a bad setting. Expected: the old settings are restored, the old version runs
# again, and the script exits 1.
set -euo pipefail
STUBS=$(mktemp -d)
LOG=$STUBS/calls.log
export LOG

cat > "$STUBS/mountpoint" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
cat > "$STUBS/sleep" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
cat > "$STUBS/aws" <<'EOF'
#!/usr/bin/env bash
case "$*" in
  *get-login-password*) echo fake-password ;;
  *get-parameters-by-path*) printf '/crisisline/app/TWILIO_AUTH_TOKEN\tfake\n/crisisline/app/BAD\t1\n' ;;
esac
EOF
cat > "$STUBS/docker" <<'EOF'
#!/usr/bin/env bash
echo "docker $*" >> "$LOG"
case "$1" in
  login) cat > /dev/null ;; # the real one reads the password from stdin
  run)
    envfile=""; prev=""
    for a in "$@"; do [ "$prev" = --env-file ] && envfile=$a; prev=$a; done
    # Remember which settings the app container started with.
    [ -n "$envfile" ] && cp "$envfile" /tmp/app-started-with.env
    ;;
  exec)
    if grep -qx 'BAD=1' /tmp/app-started-with.env; then exit 1; fi
    echo '{"status":"ready"}'
    ;;
  logs) echo "fake log line" ;;
esac
exit 0
EOF
chmod +x "$STUBS"/*
export PATH="$STUBS:$PATH"

# The running version: good settings and an image.
mkdir -p /etc/crisisline
printf 'PUBLIC_BASE_URL=https://x\nTWILIO_AUTH_TOKEN=fake\n' > /etc/crisisline/app.env
echo "registry.example/crisisline:abc" > /etc/crisisline/current-image

set +e
bash /t/server-deploy.sh registry.example/crisisline:abc crisisline.test crisisline us-east-1 > "$STUBS/out.txt" 2>&1
code=$?
set -e
cat "$STUBS/out.txt"

fail() { echo "FAIL: $1"; exit 1; }
[ "$code" -eq 1 ] || fail "expected exit 1, got $code"
grep -q 'restored the previous settings' "$STUBS/out.txt" || fail "settings were not restored"
grep -q 'rollback ready' "$STUBS/out.txt" || fail "rollback did not become ready"
grep -qx 'BAD=1' /etc/crisisline/app.env && fail "bad settings still active"
grep -qx 'BAD=1' /etc/crisisline/app.env.failed || fail "failed settings not kept for inspection"
grep -q 'crisisline:abc' /etc/crisisline/current-image || fail "current image changed"
echo "PASS: rollback restored the previous settings and the previous version is running"
