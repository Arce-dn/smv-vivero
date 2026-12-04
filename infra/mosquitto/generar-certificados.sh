#!/bin/sh
# Genera una CA y un certificado de servidor autofirmados para el listener TLS (8883).
# Uso: sh infra/mosquitto/generar-certificados.sh [nombre-del-host]
set -e
HOST=${1:-mosquitto}
DIR=$(dirname "$0")/certs
mkdir -p "$DIR"
openssl req -x509 -new -nodes -newkey rsa:2048 -days 365 -subj "/CN=SMV-CA" \
  -keyout "$DIR/ca.key" -out "$DIR/ca.crt"
openssl req -new -nodes -newkey rsa:2048 -subj "/CN=$HOST" \
  -keyout "$DIR/servidor.key" -out "$DIR/servidor.csr"
openssl x509 -req -in "$DIR/servidor.csr" -CA "$DIR/ca.crt" -CAkey "$DIR/ca.key" -CAcreateserial \
  -days 365 -out "$DIR/servidor.crt"
echo "Certificados generados en $DIR (monte la carpeta en /mosquitto/certs y descomente el listener 8883)."
