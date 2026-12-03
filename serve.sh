#!/usr/bin/env bash
# تشغيل نسخة الويب لفتحها من الآيباد أو أي جهاز على نفس شبكة الواي فاي.
set -euo pipefail
PORT="${1:-8765}"
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IP="$(hostname -I | awk '{print $1}')"
NAME="$(hostnamectl --static 2>/dev/null || hostname)"
echo "نسخة الويب تعمل الآن:"
echo "  http://${IP}:${PORT}"
echo "  http://${NAME}.local:${PORT}"
echo
echo "على الآيباد: افتح الرابط في Safari ثم زر المشاركة > إضافة إلى الشاشة الرئيسية."
echo "إذا لم يفتح الرابط، اسمح بالمنفذ مرة واحدة: sudo ufw allow ${PORT}/tcp"
echo
exec python3 -m http.server "${PORT}" --bind 0.0.0.0 --directory "${DIR}"
