#!/usr/bin/env bash
# Готовит лёгкое видео под экран: ./convert.sh ВИДЕО [ШИРИНАxВЫСОТА] [ПАПКА]
set -euo pipefail
in=${1:?Использование: ./convert.sh ВИДЕО [1920x1080] [ПАПКА]}
size=${2:-1920x1080}
[[ $size =~ ^[0-9]+x[0-9]+$ ]] || { echo "Размер нужен в виде 1920x1080" >&2; exit 1; }
w=${size%x*} h=${size#*x}
out=${3:-${XDG_DATA_HOME:-$HOME/.local/share}/live-wallpaper}
name=$(basename "${in%.*}")
mkdir -p "$out"
[[ ! -e $out/$name.mp4 ]] || { echo "Уже есть: $out/$name.mp4" >&2; exit 1; }
# Без звука, частота кадров как в исходнике, но не выше 60.
ffmpeg -v error -stats -n -i "$in" -an \
    -vf "scale=$w:$h:force_original_aspect_ratio=increase:flags=lanczos,crop=$w:$h,format=yuv420p" -fpsmax 60 \
    -c:v libx264 -preset veryfast -crf 17 -profile:v high -g 120 \
    -movflags +faststart -map_metadata -1 "$out/$name.mp4"
ffmpeg -v error -y -i "$out/$name.mp4" -frames:v 1 -update 1 "$out/$name.png"
echo "Видео: $out/$name.mp4"
echo "Первый кадр для обычного фона: $out/$name.png"
