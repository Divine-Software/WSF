---
"@divine/commons": patch
---

unblocked() no longer hangs in return() while the source is waiting.

`return()` used to wait for the source's pending `next()`, which never
settles if no value arrives. It now returns at once and closes the
source as soon as that `next()` settles, so `for await` loops over an
`unblocked()` iterator can exit while the source is idle. This lets
event streams end on server shutdown or client disconnect.
