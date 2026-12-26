#!/bin/bash
# أدوات بناء ملف APK على صندوق GitHub: apktool + build-tools + مفتاح التوقيع.
# يُستدعى من box.py عند الإقلاع. كل شيء يُنزَّل إلى /data كما تتوقعه سكربتات البوت.
set -e
BT=/data/android/build-tools/34.0.0
if [ -x "$BT/apksigner" ] && [ -f /data/tools/apktool.jar ]; then
  echo "toolchain present"
else
  sudo mkdir -p /data/tools /data/android /data/keys /data/apk
  sudo chown -R "$(id -u):$(id -g)" /data/tools /data/android /data/keys /data/apk
  if [ ! -f /data/tools/apktool.jar ]; then
    curl -fsSL -o /data/tools/apktool.jar https://github.com/iBotPeaches/Apktool/releases/download/v2.11.1/apktool_2.11.1.jar
  fi
  if [ ! -x "$BT/apksigner" ]; then
    curl -fsSL -o /tmp/bt.zip https://dl.google.com/android/repository/build-tools_r34-linux.zip
    rm -rf /tmp/bt && mkdir -p /tmp/bt && unzip -q /tmp/bt.zip -d /tmp/bt
    mkdir -p /data/android/build-tools
    SRC=$(find /tmp/bt -maxdepth 2 -name apksigner -printf '%h\n' | head -1)
    rm -rf "$BT"; cp -a "$SRC" "$BT"
    chmod +x "$BT"/* 2>/dev/null || true
  fi
  echo "toolchain installed"
fi
if [ -n "$NRMA_KEYSTORE_B64" ] && [ ! -f /data/keys/nrma-release.jks ]; then
  printf '%s' "$NRMA_KEYSTORE_B64" | base64 -d > /data/keys/nrma-release.jks
  chmod 600 /data/keys/nrma-release.jks
  echo "keystore written"
fi
[ -f /data/apk/template.apk ] || echo "WARNING: template.apk missing"
