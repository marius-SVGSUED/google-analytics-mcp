#!/bin/sh
# Materialises a Google service-account key from the environment, if one was
# supplied, so google.auth.default() has a credential source to find.
#
# A no-op on platforms that provide application default credentials natively
# (Cloud Run, GCE, GKE), where neither variable is set and the metadata server
# answers instead. That is the better posture where it is available: no key
# material exists at all.
set -eu

cred_dir="${GOOGLE_CREDENTIALS_DIR:-/tmp/gcp}"
cred_file="$cred_dir/service-account.json"

if [ -n "${GOOGLE_SERVICE_ACCOUNT_JSON_BASE64:-}" ]; then
    mkdir -p "$cred_dir"
    umask 077
    printf '%s' "$GOOGLE_SERVICE_ACCOUNT_JSON_BASE64" \
        | tr -d '\n\r' \
        | base64 -d > "$cred_file"
    unset GOOGLE_SERVICE_ACCOUNT_JSON_BASE64
elif [ -n "${GOOGLE_SERVICE_ACCOUNT_JSON:-}" ]; then
    mkdir -p "$cred_dir"
    umask 077
    printf '%s' "$GOOGLE_SERVICE_ACCOUNT_JSON" > "$cred_file"
    unset GOOGLE_SERVICE_ACCOUNT_JSON
fi

if [ -f "$cred_file" ]; then
    chmod 600 "$cred_file"
    GOOGLE_APPLICATION_CREDENTIALS="$cred_file"
    export GOOGLE_APPLICATION_CREDENTIALS

    # Validated here rather than left to the first tool call. A key whose
    # private_key newlines were reflowed by a multi-line environment editor
    # fails much later with "No key could be detected", which looks like
    # anything except a formatting problem. This is also why the base64 form is
    # the documented one.
    python -c "import json,sys; d=json.load(open(sys.argv[1])); \
sys.exit(0 if d.get('type')=='service_account' \
and '-----BEGIN' in d.get('private_key','') else 1)" "$cred_file" || {
        echo "FATAL: $cred_file is not a usable service-account key." >&2
        echo "Prefer GOOGLE_SERVICE_ACCOUNT_JSON_BASE64 over raw JSON:" >&2
        echo "multi-line env editors corrupt the private_key newlines." >&2
        exit 1
    }
fi

# Secrets are unset above, so the server process does not carry them in its
# environment where any child or crash dump would pick them up.
exec "$@"
