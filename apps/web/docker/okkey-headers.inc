# Shared response headers for the Okkey web SPA (nginx).
#
# Nested `location` blocks that call `add_header` do NOT inherit parent
# `add_header` directives. Include this snippet from every location that sets
# Cache-Control (or other headers) so CSP and other security headers stay on
# every response when they are added here.
#
# Prefer `add_header ... always` for security headers so they also appear on
# error responses. Do NOT put long-lived Cache-Control here with `always` —
# successful hashed assets / icons set Cache-Control without `always` in
# nginx.conf so missing files are not cached as immutable 404s.
#
# The SPA image currently relies on the edge proxy for HSTS; keep this file as
# the single place for SPA-level security headers.
