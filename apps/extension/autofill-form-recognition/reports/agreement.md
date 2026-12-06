# Dual-annotator agreement (live corpus)

Generated: 2026-12-06T19:18:48.393Z

## Summary

| Metric | Value |
|--------|-------|
| Live pages | 247 |
| Status match | 104/247 |
| pageKind match | 189/247 |
| Both annotated | 97 |
| Role-set match (both annotated) | 88/97 |
| Full per-field match (formId::selector) | 68/97 |
| Per-field agreements | 109/176 |
| Metric-pipeline disagreements (A∩B key/role) | 96 |
| Generated-id fields in B | 23 |
| Generated-id role-multiset match | 16/19 |

Annotator B is human-labeled (blind). Annotator A was re-labeled from a fresh headed capture using HTML5/semantic conventions only (no B, no classifier).

## Generated-id role multiset

Per-load generated DOM ids make `formId::selector` comparison fail even when roles agree. For 24 pages (23 generated-id fields in B), role **multiset** match is **16/19**.

| pageId | match | A roles | B roles |
|--------|-------|---------|---------|
| accounts.binance.com__592188c5 | true | {"username":1,"password":0,"new-password":0,"otp":0} | {"username":1,"password":0,"new-password":0,"otp":0} |
| console.yandex.cloud__cce4cf8e | false | {"username":0,"password":0,"new-password":0,"otp":0} | {"username":0,"password":0,"new-password":0,"otp":0} |
| discord.com__d04b102a | true | {"username":1,"password":1,"new-password":0,"otp":0} | {"username":1,"password":1,"new-password":0,"otp":0} |
| eda.yandex.ru__89ba3911 | false | {"username":0,"password":0,"new-password":0,"otp":0} | {"username":0,"password":0,"new-password":0,"otp":0} |
| login.salesforce.com__f48fad09 | true | {"username":1,"password":0,"new-password":0,"otp":0} | {"username":1,"password":0,"new-password":0,"otp":0} |
| login.squarespace.com__748e54d4 | true | {"username":1,"password":1,"new-password":0,"otp":0} | {"username":1,"password":1,"new-password":0,"otp":0} |
| market.yandex.ru__2812633c | false | {"username":0,"password":0,"new-password":0,"otp":0} | {"username":0,"password":0,"new-password":0,"otp":0} |
| my.modulbank.ru__38c6122e | true | {"username":1,"password":0,"new-password":0,"otp":0} | {"username":1,"password":0,"new-password":0,"otp":0} |
| online.vtb.ru__e5d9bd01 | true | {"username":1,"password":0,"new-password":0,"otp":0} | {"username":1,"password":0,"new-password":0,"otp":0} |
| passport.yandex.ru__4168feba | true | {"username":1,"password":0,"new-password":0,"otp":0} | {"username":1,"password":0,"new-password":0,"otp":0} |
| play.grafana.org__a2fff2cf | true | {"username":1,"password":1,"new-password":0,"otp":0} | {"username":1,"password":1,"new-password":0,"otp":0} |
| practicum.yandex.ru__a6499d23 | false | {"username":0,"password":0,"new-password":0,"otp":0} | {"username":0,"password":0,"new-password":0,"otp":0} |
| store.steampowered.com__27e7cdd4 | false | {"username":0,"password":1,"new-password":0,"otp":0} | {"username":1,"password":1,"new-password":0,"otp":0} |
| taxi.yandex.ru__801960e6 | false | {"username":0,"password":0,"new-password":0,"otp":0} | {"username":0,"password":0,"new-password":0,"otp":0} |
| vercel.com__a5d89579 | true | {"username":1,"password":0,"new-password":0,"otp":0} | {"username":1,"password":0,"new-password":0,"otp":0} |
| web.whatsapp.com__9bc7929b | true | {"username":1,"password":0,"new-password":0,"otp":0} | {"username":1,"password":0,"new-password":0,"otp":0} |
| www.doordash.com__2fd4777a | false | {"username":1,"password":1,"new-password":0,"otp":0} | {"username":1,"password":0,"new-password":0,"otp":0} |
| www.dropbox.com__6695a28a | true | {"username":1,"password":0,"new-password":0,"otp":0} | {"username":1,"password":0,"new-password":0,"otp":0} |
| www.facebook.com__067af5a6 | true | {"username":1,"password":1,"new-password":0,"otp":0} | {"username":1,"password":1,"new-password":0,"otp":0} |
| www.instagram.com__b820e4c7 | true | {"username":1,"password":1,"new-password":0,"otp":0} | {"username":1,"password":1,"new-password":0,"otp":0} |
| www.kinopoisk.ru__b3143dd1 | true | {"username":1,"password":0,"new-password":0,"otp":0} | {"username":1,"password":0,"new-password":0,"otp":0} |
| www.linkedin.com__d0d41a78 | true | {"username":1,"password":1,"new-password":0,"otp":0} | {"username":1,"password":1,"new-password":0,"otp":0} |
| www.notion.so__7ea9281c | false | {"username":1,"password":1,"new-password":0,"otp":0} | {"username":1,"password":0,"new-password":0,"otp":0} |
| www.patreon.com__46088363 | true | {"username":1,"password":0,"new-password":0,"otp":0} | {"username":1,"password":0,"new-password":0,"otp":0} |

## Disagreement counts by reason

- **status**: 143
- **pageKind**: 58
- **role-set**: 9
- **b-missing-field**: 32
- **b-unresolved-selector**: 26
- **b-missing-generated-id**: 5
- **a-missing-generated-id**: 4
