---
"@divine/web-service": patch
---

Close discarded inner WebResponse when an outer filter throws or replaces it.

`WebService._handleFilters()` now tracks the `WebResponse` returned by `next()`
and closes it in `finally` if the outer filter throws or returns a different
response, ensuring `WebResponse` finalizers (such as concurrency-limit permits
and `KeyedPool` entries) are not leaked.
