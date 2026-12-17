#!/usr/bin/env bash
# ІнфоКлас — підготовка учнівського ПК з Linux Mint (Cinnamon / Xfce / MATE).
# Запуск (від адміністратора):   sudo bash setup-mint.sh infoklas-kiosk_1.5.0_amd64.deb [--user ІМ'Я | --all-users] [--autologin] [--no-autostart]
#
# Для кого кіоск (якщо не вказано — скрипт запитає):
#   --user uchen7   окремий обліковий запис учня з такою назвою (типово uchen); інших записів кіоск не торкається
#   --all-users     усі користувачі ПК, крім адміністраторів (груп sudo/admin/wheel), зокрема нові
#
# Що робить:
#  1. встановлює кіоск-клієнт з .deb;
#  2. (--user) створює обліковий запис учня БЕЗ прав адміністратора (якщо його немає);
#  3. вимикає перемикання в текстові консолі (Ctrl+Alt+F1…F6) і аварійне вбивство X (Ctrl+Alt+Backspace);
#  4. вимикає гостьовий сеанс; з --autologin — ПК після ввімкнення одразу входить у запис учня (лише з --user);
#  5. кіоск стартує САМ, коли учень входить у систему (заблокованим); розблоковується, коли вчитель
#     натискає «Почати урок», і знову блокується після «Завершити урок».
#     З --no-autostart кіоск запускає лише вчитель (Veyon: `infoklas-kiosk --open`).
set -euo pipefail

STUDENT=""
FOR=""
DEB=""
AUTOLOGIN=0
AUTOSTART=1
while [ $# -gt 0 ]; do
  case "$1" in
    --autologin) AUTOLOGIN=1 ;;
    --no-autostart) AUTOSTART=0 ;;
    --all-users) FOR=all ;;
    --user) FOR=student; STUDENT="${2:-}"; shift ;;
    --user=*) FOR=student; STUDENT="${1#--user=}" ;;
    --*) echo "Невідомий параметр: $1"; exit 1 ;;
    *) DEB="$1" ;;
  esac
  shift
done

if [ "$(id -u)" -ne 0 ]; then echo "Запустіть через sudo: sudo bash $0 файл.deb [--user ІМ'Я | --all-users] [--autologin] [--no-autostart]"; exit 1; fi

is_admin() { id -nG "$1" 2>/dev/null | grep -qwE 'sudo|admin|wheel'; }
check_name() {  # порожній вивід — назва годиться
  if ! printf '%s' "$1" | grep -qE '^[a-z_][a-z0-9_-]{0,31}$'; then echo "назва — латинські малі літери, цифри, _ і -, починається з літери (напр. uchen, uchen7)"; return; fi
  if [ "$1" = "${SUDO_USER:-}" ] || [ "$1" = root ]; then echo "це ваш обліковий запис адміністратора — оберіть іншу назву"; return; fi
  if id "$1" >/dev/null 2>&1 && is_admin "$1"; then echo "'$1' — обліковий запис АДМІНІСТРАТОРА; кіоск у ньому заблокував би обслуговування ПК"; return; fi
}
if [ -z "$FOR" ]; then
  if [ -t 0 ]; then
    echo "Для кого встановити кіоск на цьому ПК?"
    echo "  1 — окремий обліковий запис учня (рекомендовано; назву оберете далі, типово uchen)"
    echo "  2 — усі користувачі ПК, крім адміністраторів"
    read -r -p "Ваш вибір [Enter = 1]: " a
    [ "$a" = 2 ] && FOR=all || FOR=student
  else FOR=student; fi
fi
if [ "$FOR" = student ]; then
  if [ -z "$STUDENT" ] && [ -t 0 ]; then
    while :; do
      read -r -p "Назва облікового запису учня [Enter = uchen]: " STUDENT
      STUDENT="${STUDENT:-uchen}"; err="$(check_name "$STUDENT")"
      [ -z "$err" ] && break; echo "   $err"
    done
  fi
  STUDENT="${STUDENT:-uchen}"
  err="$(check_name "$STUDENT")"; if [ -n "$err" ]; then echo "Обліковий запис '$STUDENT': $err."; exit 1; fi
elif [ "$AUTOLOGIN" = 1 ]; then
  echo "Автовхід доступний лише для окремого запису учня (--user) — пропускаю."; AUTOLOGIN=0
fi

echo "== 1. Встановлення кіоску"
if [ -n "$DEB" ] && [ -f "$DEB" ]; then
  apt-get install -y "$(realpath "$DEB")"
else
  echo "   (файл .deb не вказано — пропускаю; можна встановити пізніше: sudo apt install ./infoklas-kiosk_*.deb)"
fi
KIOSK_BIN="$(command -v infoklas-kiosk || echo /opt/InfoKlas\ Kiosk/infoklas-kiosk)"

if [ "$FOR" = student ]; then
  echo "== 2. Обліковий запис учня: $STUDENT"
  if ! id "$STUDENT" >/dev/null 2>&1; then
    adduser --disabled-password --gecos "$STUDENT" "$STUDENT"
    echo "   Задайте пароль для $STUDENT (знатиме лише вчитель; з --autologin його вводити не треба):"
    passwd "$STUDENT"
  fi
  for g in sudo adm lpadmin; do deluser "$STUDENT" "$g" >/dev/null 2>&1 || true; done
  echo "   $STUDENT не має прав адміністратора."
else
  echo "== 2. Усі користувачі ПК, крім адміністраторів (окремий запис учня не створюється)"
fi

echo "== 3. Заборона текстових консолей і Ctrl+Alt+Backspace"
mkdir -p /etc/X11/xorg.conf.d
cat > /etc/X11/xorg.conf.d/90-infoklas.conf <<'CONF'
Section "ServerFlags"
    Option "DontVTSwitch" "true"
    Option "DontZap"      "true"
EndSection
CONF

echo "== 4. Екран входу (LightDM)"
mkdir -p /etc/lightdm/lightdm.conf.d
{
  echo "[Seat:*]"
  echo "allow-guest=false"
  if [ "$AUTOLOGIN" = 1 ]; then
    echo "autologin-user=$STUDENT"
    echo "autologin-user-timeout=0"
  fi
} > /etc/lightdm/lightdm.conf.d/90-infoklas.conf
[ "$AUTOLOGIN" = 1 ] && echo "   Автовхід у $STUDENT увімкнено."

if [ "$AUTOSTART" = 1 ]; then KIOSK_EXEC="\"$KIOSK_BIN\" --from-login"; NAME="InfoKlas Kiosk"
else KIOSK_EXEC="\"$KIOSK_BIN\" --restore-keys"; NAME="InfoKlas: відновлення клавіш"; fi
desktop_file() {
  cat <<DESK
[Desktop Entry]
Type=Application
Name=$NAME
Exec=$1
X-GNOME-Autostart-enabled=true
X-GNOME-Autostart-Delay=2
NoDisplay=true
Terminal=false
DESK
}
if [ "$FOR" = student ]; then
  echo "== 5. Вхід учня ($STUDENT): $NAME"
  rm -f /etc/xdg/autostart/infoklas-kiosk.desktop /usr/local/bin/infoklas-kiosk-login
  HOME_DIR="$(getent passwd "$STUDENT" | cut -d: -f6)"
  install -d -o "$STUDENT" -g "$STUDENT" "$HOME_DIR/.config/autostart"
  desktop_file "$KIOSK_EXEC" > "$HOME_DIR/.config/autostart/infoklas-kiosk.desktop"
  chown "$STUDENT:$STUDENT" "$HOME_DIR/.config/autostart/infoklas-kiosk.desktop"
  USERS="$STUDENT"
else
  echo "== 5. Вхід будь-якого користувача, крім адміністраторів: $NAME"
  # спільний автозапуск; адміністраторам (sudo/admin/wheel) кіоск не запускається
  cat > /usr/local/bin/infoklas-kiosk-login <<SH
#!/bin/sh
# ІнфоКлас: кіоск при вході в систему — для всіх, крім адміністраторів
id -nG | grep -qwE 'sudo|admin|wheel' && exit 0
exec $KIOSK_EXEC
SH
  chmod 755 /usr/local/bin/infoklas-kiosk-login
  mkdir -p /etc/xdg/autostart
  desktop_file /usr/local/bin/infoklas-kiosk-login > /etc/xdg/autostart/infoklas-kiosk.desktop
  USERS="$(getent passwd | awk -F: '$3>=1000 && $3<60000 {print $1}')"
fi

# Блокування екрана й заставка не потрібні — кіоск сам блокує ПК
for u in $USERS; do
  is_admin "$u" && continue
  su - "$u" -c "dbus-run-session gsettings set org.cinnamon.desktop.screensaver lock-enabled false" >/dev/null 2>&1 || true
done

echo
echo "Готово. Перезавантажте ПК."
if [ "$FOR" = student ]; then echo "Кіоск стартуватиме в обліковому записі '$STUDENT'. Інших записів це не стосується."
else echo "Кіоск стартуватиме в усіх облікових записах, крім адміністраторів (груп sudo/admin/wheel), зокрема в нових."; fi
echo "Перший запуск кіоску попросить адресу сервера, номер ПК і логін вчителя — один раз у кожному обліковому записі."
echo "Порада: увійдіть в обліковий запис учня й переконайтеся, що Ctrl+Alt+F2 не перемикає в консоль."
