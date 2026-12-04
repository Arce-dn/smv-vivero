#!/bin/sh
# Genera el archivo de contraseñas del broker a partir de variables de entorno y
# arranca Mosquitto. Así las claves no quedan en el repositorio (C8).
set -e
ARCHIVO=/mosquitto/data/passwd
: "${MQTT_CLAVE_CENTRAL:?Defina MQTT_CLAVE_CENTRAL}"
: "${MQTT_CLAVE_NODOS:?Defina MQTT_CLAVE_NODOS}"
rm -f "$ARCHIVO"
touch "$ARCHIVO"
chmod 0700 "$ARCHIVO"
mosquitto_passwd -b "$ARCHIVO" servicio-central "$MQTT_CLAVE_CENTRAL"
for zona in ${ZONAS:-A B C}; do
  mosquitto_passwd -b "$ARCHIVO" "nodo-$zona" "$MQTT_CLAVE_NODOS"
done
chown mosquitto:mosquitto "$ARCHIVO" 2>/dev/null || true
exec /usr/sbin/mosquitto -c /mosquitto/config/mosquitto.conf
