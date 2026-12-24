#!/usr/bin/env bash
# Установка для текущего пользователя, без sudo. Удаление: ./install.sh --remove
set -euo pipefail
uuid=live-wallpaper@local
src=$(cd "$(dirname "$0")" && pwd)/extension
dst=${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$uuid

if [[ ${1:-} == --remove ]]; then
    gnome-extensions disable "$uuid" 2>/dev/null || true
    rm -rf -- "$dst"
    echo "Расширение удалено."
    exit
fi
mkdir -p "$dst/schemas"
cp "$src"/{extension.js,renderer.js,prefs.js,metadata.json} "$dst/"
cp "$src"/schemas/*.xml "$dst/schemas/"
glib-compile-schemas --strict "$dst/schemas"
echo "Готово. Выйдите из системы и войдите снова, затем:"
echo "  gnome-extensions enable $uuid"
echo "  gnome-extensions prefs $uuid"
