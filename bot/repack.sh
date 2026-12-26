#!/usr/bin/env bash
set -euo pipefail
APPDIR=$1 OUT=$2 PKG=$3 LABEL=$4
BT=/data/android/build-tools/34.0.0
KS=/data/keys/nrma-release.jks
APKTOOL=/data/tools/apktool.jar
TEMPLATE=/data/apk/template.apk
: "${NRMA_KS_PASS:?NRMA signing credential unavailable}"
test -r "$KS" && test -r "$TEMPLATE" && test -r "$APKTOOL"
W=$(mktemp -d /data/apk/work.XXXXXX)
trap 'rm -rf -- "$W"' EXIT
java -jar "$APKTOOL" d -f "$TEMPLATE" -o "$W/base" >"$W/decode.log" 2>&1
rm -rf -- "$W/base/assets"
mkdir -p "$W/base/assets"
cp -a -- "$APPDIR/." "$W/base/assets/"
python3 - "$W/base/AndroidManifest.xml" "$PKG" "$LABEL" <<'PY'
import re,sys
from pathlib import Path
from xml.sax.saxutils import escape
p,pkg,label=sys.argv[1:]
if not re.fullmatch(r'[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+',pkg):
    raise SystemExit('Invalid APK package')
p=Path(p)
s=p.read_text(encoding='utf-8')
s,n=re.subn(r'package="[^"]*"',lambda m:'package="'+pkg+'"',s,count=1)
s,k=re.subn(r'android:label="[^"]*"',lambda m:'android:label="'+escape(label,{'"':'&quot;'})+'"',s,count=1)
if n!=1 or k!=1:
    raise SystemExit('APK template manifest did not have expected fields')
p.write_text(s,encoding='utf-8')
PY
java -jar "$APKTOOL" b "$W/base" -o "$W/unsigned.apk" >"$W/build.log" 2>&1
"$BT/zipalign" -f 4 "$W/unsigned.apk" "$W/aligned.apk"
mkdir -p -- "$(dirname "$OUT")"
"$BT/apksigner" sign --ks "$KS" --ks-pass env:NRMA_KS_PASS --key-pass env:NRMA_KS_PASS --v1-signing-enabled false --v2-signing-enabled true --v3-signing-enabled true --out "$W/signed.apk" "$W/aligned.apk"
"$BT/apksigner" verify "$W/signed.apk"
mv -f -- "$W/signed.apk" "$OUT"
