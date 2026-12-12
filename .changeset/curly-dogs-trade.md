---
"@divine/web-service": patch
---

Check channel closed/destroyed state in WebRequest.signal.

`WebRequest.signal` now aborts immediately if the underlying socket or HTTP/2
stream is already closed or destroyed when first accessed, even if
`incomingMessage.aborted` is false after the request body has been consumed.
