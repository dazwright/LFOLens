#!/usr/bin/env bash
# Generates all macOS (.pkg) and Windows (Inno Setup .exe) installer branding
# assets from the canonical Daz Corp logo image.
set -euo pipefail

SRC_LOGO="public/assets/aistudio/Gemini_Generated_Image_xjogfrxjogfrxjog_d54f4611.jpeg"
OUT_DIR="installer/assets"

mkdir -p "${OUT_DIR}"

# Renders a square rounded-corner dark emblem PNG with Retina DPI metadata and clean margin for macOS Installer.
build_macos_emblem() {
  local out_file="$1"
  local border_color="$2"
  local badge_px=300
  local logo_px=260
  local radius=36
  local pad_px=24

  # Resize the source logo onto a solid black rounded rectangle with a subtle border,
  # add clean transparent bottom-left padding, and tag 144 DPI (162x162 pt Retina).
  convert \
    \( "${SRC_LOGO}" -resize "${logo_px}x${logo_px}" -gravity center -background "#000000" -extent "${badge_px}x${badge_px}" \) \
    \( -size "${badge_px}x${badge_px}" xc:none -fill white -draw "roundrectangle 2,2 $((badge_px-3)),$((badge_px-3)) ${radius},${radius}" \) \
    -alpha off -compose CopyOpacity -composite \
    -compose Over -stroke "${border_color}" -strokewidth 2 -fill none -draw "roundrectangle 2,2 $((badge_px-3)),$((badge_px-3)) ${radius},${radius}" \
    -gravity northeast -background none -extent "$((badge_px+pad_px))x$((badge_px+pad_px))" \
    -units PixelsPerInch -density 144 \
    "PNG32:${out_file}"
}

# Renders a vertical black sidebar BMP with the centered Daz Corp logo for Inno Setup WizardImageFile.
build_windows_wizard_banner() {
  local width="$1"
  local height="$2"
  local logo_size="$3"
  local out_file="$4"

  convert \
    -size "${width}x${height}" xc:"#000000" \
    \( "${SRC_LOGO}" -resize "${logo_size}x${logo_size}" \) \
    -gravity center -composite \
    -type TrueColor -alpha off \
    "BMP3:${out_file}"
}

# Renders a square top-right header BMP for Inno Setup WizardSmallImageFile.
build_windows_small_logo() {
  local size="$1"
  local out_file="$2"

  convert "${SRC_LOGO}" \
    -resize "${size}x${size}" \
    -gravity center -background "#000000" -extent "${size}x${size}" \
    -type TrueColor -alpha off \
    "BMP3:${out_file}"
}

# 1. Master 512x512 PNG icon (used by JUCE CMake ICON_BIG and macOS Welcome screen)
convert "${SRC_LOGO}" \
  -resize 512x512 \
  -gravity center -background "#000000" -extent 512x512 \
  "PNG24:${OUT_DIR}/daz-corp-icon-512.png"

# 2. macOS .pkg Installer background emblems (Light Mode & Dark Mode, 160x160 pt @2x)
build_macos_emblem "${OUT_DIR}/macos-pkg-bg.png" "rgba(255,255,255,0.12)"
build_macos_emblem "${OUT_DIR}/macos-pkg-bg-dark.png" "rgba(255,255,255,0.22)"

# 3. Windows Inno Setup multi-resolution .ico (SetupIconFile & UninstallDisplayIcon)
convert "${SRC_LOGO}" \
  -background "#000000" \
  -define icon:auto-resize=256,128,64,48,32,24,16 \
  "${OUT_DIR}/daz-corp-setup.ico"

# 4. Windows Inno Setup left sidebar banners (100% DPI 164x314 & 200% DPI 328x628, 24-bit BMP3)
build_windows_wizard_banner 164 314 140 "${OUT_DIR}/windows-wizard-100.bmp"
build_windows_wizard_banner 328 628 280 "${OUT_DIR}/windows-wizard-200.bmp"

# 5. Windows Inno Setup top-right small header logos (100% DPI 55x55 & 200% DPI 110x110, 24-bit BMP3)
build_windows_small_logo 55 "${OUT_DIR}/windows-small-100.bmp"
build_windows_small_logo 110 "${OUT_DIR}/windows-small-200.bmp"

echo "Generated Daz Corp installer assets in ${OUT_DIR}:"
ls -lh "${OUT_DIR}"
