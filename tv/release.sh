#!/bin/sh
# Builds the signed release APK that goes on the GitHub release.
#
#   ./release.sh            -> build/ps1-soundscope-tv-<version>.apk (arm64-v8a, armeabi-v7a, x86_64)
#   ./release.sh make-key   one-time: creates the release key
#
# Release key: $RELEASE_KEYSTORE (default ~/.android/ps1-soundscope-release.jks), alias "release".
# Its password is in the macOS login keychain, service "ps1-soundscope-release". Back up both:
# an install only takes updates signed with the same key.
#
# Debug builds are signed with debug.keystore, so going between a debug and a release
# install means uninstalling first, which loses the app's settings.
set -eu
RELEASE_KEYSTORE=${RELEASE_KEYSTORE:-$HOME/.android/ps1-soundscope-release.jks}
KEYCHAIN_SERVICE=ps1-soundscope-release
JAVA_HOME=${JAVA_HOME:-/opt/homebrew/opt/openjdk}
PATH=$JAVA_HOME/bin:$PATH
export JAVA_HOME PATH

cd "$(dirname "$0")"

release_pass() {
    security find-generic-password -s "$KEYCHAIN_SERVICE" -w 2>/dev/null || {
        echo "no '$KEYCHAIN_SERVICE' password in the keychain; run ./release.sh make-key" >&2
        exit 1
    }
}

case ${1:-build} in
build) ;;
make-key)
    if [ -e "$RELEASE_KEYSTORE" ]; then
        echo "$RELEASE_KEYSTORE already exists; not replacing it." >&2
        exit 1
    fi
    mkdir -p "$(dirname "$RELEASE_KEYSTORE")"
    # Save the password first and read it back, so a key never exists without it.
    # `security -i` takes the command on stdin, keeping the password out of the process list.
    pw=$(openssl rand -base64 24)
    printf 'add-generic-password -U -a release -s %s -w %s\n' "$KEYCHAIN_SERVICE" "$pw" | security -i >/dev/null
    RELEASE_PASS=$(release_pass)
    [ "$RELEASE_PASS" = "$pw" ] || { echo "keychain read-back failed; no key created" >&2; exit 1; }
    export RELEASE_PASS
    keytool -genkeypair -keystore "$RELEASE_KEYSTORE" -storetype PKCS12 -storepass:env RELEASE_PASS \
        -alias release -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Lulalab" >/dev/null 2>&1
    chmod 600 "$RELEASE_KEYSTORE"
    echo "created $RELEASE_KEYSTORE"
    echo "password saved in the login keychain as '$KEYCHAIN_SERVICE'; back up both"
    exit 0
    ;;
*)
    echo "usage: $0 [make-key]" >&2
    exit 2
    ;;
esac

[ -e "$RELEASE_KEYSTORE" ] || { echo "no $RELEASE_KEYSTORE; run ./release.sh make-key" >&2; exit 1; }
pass=$(release_pass)
version=$(sed -n 's/^ *versionName = "\(.*\)"/\1/p' app/build.gradle.kts)
version=${version%-soundscope}

# build.gradle.kts signs with the key named in local.properties: add it for this build only.
saved=$(mktemp)
cp local.properties "$saved"
trap 'cp "$saved" local.properties; rm -f "$saved"' EXIT INT TERM
chmod 600 local.properties
printf 'storeFile=%s\nstorePassword=%s\nkeyAlias=release\nkeyPassword=%s\n' \
    "$RELEASE_KEYSTORE" "$pass" "$pass" >>local.properties

./gradlew assembleRelease

apk=build/ps1-soundscope-tv-$version.apk
mkdir -p build
cp app/build/outputs/apk/release/app-release.apk "$apk"
SDK=$(sed -n 's/^sdk.dir=//p' "$saved")
"$(ls -d "$SDK"/build-tools/* | tail -1)/apksigner" verify --print-certs "$apk" | grep -m2 "certificate SHA-256\|certificate DN"
echo "$apk"
