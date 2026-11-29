#!/bin/sh
set -eu

case "${SREZ_INDEXING_ENABLED:-false}" in
  true) public_robots="";;
  false) public_robots="noindex";;
  *) echo "SREZ_INDEXING_ENABLED must be true or false" >&2; exit 1;;
esac

printf 'map $request_uri $srez_robots_tag {\n' > /tmp/srez-indexing.conf
printf '    default "noindex";\n' >> /tmp/srez-indexing.conf
printf '    ~^/(\\?|$) "%s";\n' "$public_robots" >> /tmp/srez-indexing.conf
printf '    ~^/(catalog|brands|products)(/|\\?|$) "%s";\n' "$public_robots" >> /tmp/srez-indexing.conf
printf '    ~^/(media|assets)(/|\\?|$) "%s";\n' "$public_robots" >> /tmp/srez-indexing.conf
printf '}\n' >> /tmp/srez-indexing.conf

exec nginx -g 'daemon off;'
