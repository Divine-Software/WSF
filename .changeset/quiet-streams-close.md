---
"@divine/web-service": patch
---

Close SSE sources when the response closes.

`EventStreamResponse` now closes its source when the response is
closed, so a discarded response (for instance when an outer filter
throws, or for a `HEAD` request) no longer leaves a `PubSub`
subscription behind. A source that is still running is closed
without waiting for it, since `return()` cannot finish until a
pending `next()` does, and `close()` must not hang on a stream that
is waiting for its next event.

A source that fails because the client went away no longer logs an
`Unexpected EventStream error` or sends an error event.
