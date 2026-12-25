#!/bin/sh
# certificates.sh <new folder>: an issuer for one run of the tests, and certificates of localhost
# in <name>.crt and <name>.key: good, expired, other-host, self-signed and unknown (of an issuer
# that nobody trusts). issuer.crt is what a test device trusts. Delete the folder afterwards.
set -eu
umask 077
mkdir "$1"
cd "$1"
key() { openssl ecparam -name prime256v1 -genkey -noout -out "$1.key" 2>/dev/null; }
issuer() {
  key "$1"
  openssl req -x509 -new -key "$1.key" -days 2 -subj "/CN=Hylo test $1" -out "$1.crt" \
    -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign 2>/dev/null
}
leaf() { # name issuer host from to
  key "$1"
  openssl req -new -key "$1.key" -subj "/CN=$3" -out "$1.csr" 2>/dev/null
  printf 'subjectAltName=DNS:%s\nextendedKeyUsage=serverAuth\nbasicConstraints=critical,CA:FALSE\n' "$3" >"$1.ext"
  touch "$2.db"
  printf '[a]\ndatabase=%s.db\nserial=%s.serial\nnew_certs_dir=.\ndefault_md=sha256\npolicy=p\nunique_subject=no\n[p]\ncommonName=supplied\n' "$2" "$2" >"$2.conf"
  [ -f "$2.serial" ] || openssl rand -hex 8 >"$2.serial"
  openssl ca -batch -notext -config "$2.conf" -name a -keyfile "$2.key" -cert "$2.crt" -in "$1.csr" \
    -out "$1.crt" -extfile "$1.ext" -startdate "$4" -enddate "$5" 2>/dev/null
}
now=$(date -u +%s)
at() { date -u -r $((now + $1 * 86400)) +%y%m%d%H%M%SZ; }
issuer issuer
issuer nobody
leaf good issuer localhost "$(at -1)" "$(at 1)"
leaf expired issuer localhost "$(at -3)" "$(at -1)"
leaf other-host issuer other.test "$(at -1)" "$(at 1)"
leaf unknown nobody localhost "$(at -1)" "$(at 1)"
key self-signed
openssl req -x509 -new -key self-signed.key -days 2 -subj "/CN=localhost" -out self-signed.crt \
  -addext subjectAltName=DNS:localhost 2>/dev/null
rm -f *.csr *.ext *.db* *.serial* *.conf *.pem nobody.*
