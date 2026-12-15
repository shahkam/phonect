#!/bin/sh
# Builds the phonect Android device server:
#   Java sources -> javac (--release 8, against android.jar)
#                -> d8    (dex, min API 26)
#                -> engine-src/dist/phonect-server.jar (contains classes.dex)
#
# Toolchain lookup, in order:
#   javac:       $JAVA_HOME/bin/javac, the workspace JDK under
#                ~/workspace/balad-lite/.tools/jdk, then javac on PATH
#   android.jar: $ANDROID_JAR, the workspace SDK under
#                ~/workspace/balad-lite/.tools/android-sdk, then
#                $ANDROID_HOME / $ANDROID_SDK_ROOT / ~/Android/Sdk
#   d8:          $D8, the workspace SDK build-tools, then the SDK roots above
#
# The output jar is what gets pushed to the phone and run with app_process;
# see server/README.md.

set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SRC_DIR="$SCRIPT_DIR/server/src/main/java"
BUILD_DIR="$SCRIPT_DIR/build/server"
CLASSES_DIR="$BUILD_DIR/classes"
DIST_DIR="$SCRIPT_DIR/dist"
OUTPUT_JAR="$DIST_DIR/phonect-server.jar"
WORKSPACE_TOOLS="$HOME/workspace/balad-lite/.tools"

fail() {
    echo "build-server: $*" >&2
    exit 1
}

# Echo the highest-sorting path matching the given glob patterns, or nothing.
newest_match() {
    # shellcheck disable=SC2086
    ls -d $1 2>/dev/null | sort -V | tail -n 1
}

# ---- locate javac -----------------------------------------------------------
JAVAC=""
if [ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/javac" ]; then
    JAVAC="$JAVA_HOME/bin/javac"
elif [ -x "$WORKSPACE_TOOLS/jdk/bin/javac" ]; then
    JAVAC="$WORKSPACE_TOOLS/jdk/bin/javac"
elif command -v javac >/dev/null 2>&1; then
    JAVAC=$(command -v javac)
fi
[ -n "$JAVAC" ] || fail "javac not found; set JAVA_HOME to a JDK 8+ installation"

# The d8 launcher script shells out to `java`, so make sure the JDK we just
# found is the one it will use even when java is not on PATH.
JAVAC_DIR=$(dirname -- "$JAVAC")
JAVA_HOME=$(dirname -- "$JAVAC_DIR")
export JAVA_HOME
PATH="$JAVAC_DIR:$PATH"
export PATH

# ---- locate android.jar -----------------------------------------------------
ANDROID_JAR_RESOLVED=""
if [ -n "${ANDROID_JAR:-}" ] && [ -f "$ANDROID_JAR" ]; then
    ANDROID_JAR_RESOLVED="$ANDROID_JAR"
else
    for root in "$WORKSPACE_TOOLS/android-sdk" \
                "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" \
                "$HOME/Android/Sdk" "$HOME/Library/Android/sdk"; do
        [ -n "$root" ] || continue
        candidate=$(newest_match "$root/platforms/android-*/android.jar")
        if [ -n "$candidate" ] && [ -f "$candidate" ]; then
            ANDROID_JAR_RESOLVED="$candidate"
            break
        fi
    done
fi
[ -n "$ANDROID_JAR_RESOLVED" ] || fail "android.jar not found; set ANDROID_JAR or ANDROID_HOME"

# ---- locate d8 --------------------------------------------------------------
D8_RESOLVED=""
if [ -n "${D8:-}" ] && [ -x "$D8" ]; then
    D8_RESOLVED="$D8"
else
    for root in "$WORKSPACE_TOOLS/android-sdk" \
                "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" \
                "$HOME/Android/Sdk" "$HOME/Library/Android/sdk"; do
        [ -n "$root" ] || continue
        candidate=$(newest_match "$root/build-tools/*/d8")
        if [ -n "$candidate" ] && [ -x "$candidate" ]; then
            D8_RESOLVED="$candidate"
            break
        fi
    done
fi
[ -n "$D8_RESOLVED" ] || fail "d8 not found; set D8 or ANDROID_HOME"

echo "build-server: javac       $JAVAC"
echo "build-server: android.jar $ANDROID_JAR_RESOLVED"
echo "build-server: d8          $D8_RESOLVED"

# ---- compile ----------------------------------------------------------------
rm -rf "$CLASSES_DIR"
mkdir -p "$CLASSES_DIR" "$DIST_DIR"

SOURCES_FILE="$BUILD_DIR/sources.txt"
find "$SRC_DIR" -name '*.java' | sort > "$SOURCES_FILE"
[ -s "$SOURCES_FILE" ] || fail "no Java sources under $SRC_DIR"

"$JAVAC" --release 8 -cp "$ANDROID_JAR_RESOLVED" -d "$CLASSES_DIR" @"$SOURCES_FILE"

# ---- dex --------------------------------------------------------------------
# d8 writes a jar containing classes.dex when the output name ends in .jar.
rm -f "$OUTPUT_JAR"
# shellcheck disable=SC2046
"$D8_RESOLVED" --release --min-api 26 --lib "$ANDROID_JAR_RESOLVED" \
    --output "$OUTPUT_JAR" $(find "$CLASSES_DIR" -name '*.class' | sort)

[ -f "$OUTPUT_JAR" ] || fail "d8 did not produce $OUTPUT_JAR"

# ---- verify -----------------------------------------------------------------
if command -v unzip >/dev/null 2>&1; then
    LISTING=$(unzip -l "$OUTPUT_JAR")
elif command -v jar >/dev/null 2>&1; then
    LISTING=$(jar tf "$OUTPUT_JAR")
else
    LISTING=""
fi
if [ -n "$LISTING" ]; then
    echo "$LISTING"
    case "$LISTING" in
        *classes.dex*) ;;
        *) fail "$OUTPUT_JAR does not contain classes.dex" ;;
    esac
fi

echo "build-server: OK -> $OUTPUT_JAR"
