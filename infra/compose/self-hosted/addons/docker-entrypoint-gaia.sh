#!/bin/sh
set -eu

password_file="${MOSQUITTO_DYNSEC_ADMIN_PASSWORD_FILE:-/run/secrets/mqtt_dynsec_admin_password}"
config_file="/mosquitto/data/dynamic-security.json"
admin_user="${MOSQUITTO_DYNSEC_ADMIN_USERNAME:-gaia-dynsec-admin}"

if [ ! -s "$password_file" ]; then
  echo "Mosquitto Dynamic Security administrator password is unavailable." >&2
  exit 1
fi

if [ ! -s "$config_file" ]; then
  umask 077
  mosquitto_ctrl dynsec init "$config_file" "$admin_user" "$(cat "$password_file")"
fi

chown mosquitto:mosquitto "$config_file"
chmod 600 "$config_file"
exec mosquitto -c /mosquitto/config/mosquitto.conf
