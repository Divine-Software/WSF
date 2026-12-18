# @divine/web-service

## 2.0.0-v2.15

### Patch Changes

- 3b3a078: Use default serializer if content negotiation fails.

## 2.0.0-v2.14

### Major Changes

- bc85c81: Divine WSF is now published as ESM instead of CommonJS.

### Minor Changes

- 649e420: Exposed handleRequest() so subclasses may run each request in a Fiber.
- 0d0b704: Added WebRequest.signal and WebResponse.addFinalizer.
- fcfb53d: Added RateLimitFilter, ConcurrencyLimitFilter, FairConcurrencyLimitFilter.

### Patch Changes

- 8b13b29: Check channel closed/destroyed state in WebRequest.signal.
  
  `WebRequest.signal` now aborts immediately if the underlying socket or HTTP/2
  stream is already closed or destroyed when first accessed, even if
  `incomingMessage.aborted` is false after the request body has been consumed.
- 7b47186: Close discarded inner WebResponse when an outer filter throws or replaces it.
  
  `WebService._handleFilters()` now tracks the `WebResponse` returned by `next()`
  and closes it in `finally` if the outer filter throws or returns a different
  response, ensuring `WebResponse` finalizers (such as concurrency-limit permits
  and `KeyedPool` entries) are not leaked.
- 060f60b: PayloadSerDesFilter extends WebFilterBase; args param dropped
- 17743c0: Bumped deps.
- 51a0497: Close SSE sources when the response closes.
  
  `EventStreamResponse` now closes its source when the response is
  closed, so a discarded response (for instance when an outer filter
  throws, or for a `HEAD` request) no longer leaves a `PubSub`
  subscription behind. A source that is still running is closed
  without waiting for it, since `return()` cannot finish until a
  pending `next()` does, and `close()` must not hang on a stream that
  is waiting for its next event.
  
  A source that fails because the client went away no longer logs an
  `Unexpected EventStream error` or sends an error event.
- Updated dependencies [eea057c]
- Updated dependencies [17743c0]
- Updated dependencies [3176600]
- Updated dependencies [bc85c81]
  - @divine/commons@2.0.0-v2.2
  - @divine/headers@3.0.0-v2.3

## 2.0.0-v2.13

### Minor Changes

- 1aa9531: Changed signature of authorize to not use overloads at all.

### Patch Changes

- 07f69df: Extended RESTResource to allow any DTKey key, not just strings.

## 2.0.0-v2.12

### Patch Changes

- 4524bed: Use overloads for authorize/dtbAuthorize.

## 2.0.0-v2.11

### Patch Changes

- 05a8e07: Disable content encoding negotiation for event streams.

## 2.0.0-v2.10

### Minor Changes

- 8188c63: Event streams treat `null` as empty `data:` lines, and will no longer block such events when parsing.
- a769477: The default SSE keepalive timeout can now be configured. New default is 10 seconds.

## 2.0.0-v2.9

### Minor Changes

- bab35e3: Individual PayloadSerDesFilter methods are no longer abstract.

## 2.0.0-v2.8

### Minor Changes

- 2e2c898: Allow user to opt out of the default integer handling.

### Patch Changes

- 0fed689: TSDoc fixes.

## 2.0.0-v2.7

### Patch Changes

- 6fa0a1a: Added DataTableBase.returnRecord().

## 2.0.0-v2.6

### Patch Changes

- c56895f: The only supported place to modify the DataTable records are in toWebResponse().

## 2.0.0-v2.5

### Patch Changes

- 4a64e7c: Allow location() to return undefined, if entity location is unknown.
- 058d145: URIString -> SafeURIString. Force API usage.

## 2.0.0-v2.4

### Patch Changes

- 83d3ef6: Accept bigint in a few more places where number is already accepted.
- c0a4f54: Moved Precondition.assert to DataTableBase and WebArguments.

## 2.0.0-v2.3

### Minor Changes

- 301e5a0: The default RESTResource.transform() method is now recursive.
- 62da631: Wherever string | URL is used, also accept URIString.

## 2.0.0-v2.2

### Patch Changes

- a82593a: RESTResource.append() is an abstract method, not a property.

## 2.0.0-v2.1

### Patch Changes

- 4347979: Export BasicTypes, Params and StringParams from @divine/uri.

## 2.0.0-v2.0

### Major Changes

- c457bd7: Require NodeJS 22.
- 9693bef: JSON/TOML/YAML now use bigint for all integers and number for floats.
- 0f7427a: "public" protected members no longer use a leading underscore.

### Minor Changes

- 1fb49e1: Parameterized WebArguments.
- 8e58733: RESTResource.
- 4d879fc: Bumped deps, including TS.
- f6e8c96: Added support for content negotiation.
- 04b7c7c: Added WebArguments.integer() for bigint params.
- 9d2fa9a: Bumped deps.
- 4d68b7c: Now using Partial<Console> for loggers.
- 265d76d: Precondition handling.
- 881cb26: Added WebServier.initialService property.

### Patch Changes

- c21dc0a: Improved initialService typing.
- 5c8ba4d: Bumped dev deps (incl. eslint, typescript).
- b04f74c: Replaced toObject/toPrimitive with wrap/unwrap/Wrap<T>/Unwrappable<T>.
- Updated dependencies [edb2b71]
- Updated dependencies [c457bd7]
- Updated dependencies [5355c29]
- Updated dependencies [9693bef]
- Updated dependencies [3391e7d]
- Updated dependencies [e3a4d2e]
- Updated dependencies [0ecbe14]
- Updated dependencies [487ac86]
- Updated dependencies [4d879fc]
- Updated dependencies [3cf79fb]
- Updated dependencies [f6e8c96]
- Updated dependencies [6177c73]
- Updated dependencies [0a57e8d]
- Updated dependencies [69bc813]
- Updated dependencies [6d08a9d]
- Updated dependencies [d9d41a4]
- Updated dependencies [fdc19f2]
- Updated dependencies [a5dffeb]
- Updated dependencies [5c8ba4d]
- Updated dependencies [b04f74c]
- Updated dependencies [a07c7b5]
  - @divine/uri@2.0.0-v2.0
  - @divine/commons@2.0.0-v2.0
  - @divine/headers@2.1.0-v2.0

## 1.0.0

### Minor Changes

- 364572a: Added WebError.setHeader(), like in WebResponse.
- a3ce388: Log request times, warn when requests are slow.

### Patch Changes

- Updated dependencies [2ac21e8]
- Updated dependencies [d9cdf40]
  - @divine/uri@0.5.0

## 0.5.0

### Minor Changes

- 8e73121: WebService now links back to the WebServer where it's mounted.
- 47dbe79: Multi-protocol (HTTPS/HTTP2) and multi-port (WebServerProxy) support.
- 0eccaef: Added EVENT_FORMAT to EventAttributes, to override the serialization format.
- 537fa7b: Graceful shutdown and SSE support with HTTP/2.

### Patch Changes

- Updated dependencies [537fa7b]
  - @divine/commons@0.5.0
  - @divine/uri@0.4.8

## 0.4.6

### Patch Changes

- da2ec7e: Revert upgrade to CUID2 (it requires NodeJS 16)
- Updated dependencies [e6c56ed]
- Updated dependencies [53cbbf1]
- Updated dependencies [a9c9f7b]
- Updated dependencies [7b23f38]
  - @divine/uri@0.4.7
  - @divine/headers@2.0.4

## 0.4.5

### Patch Changes

- b071400: Resources can now return AsyncIterable for SSE streams (just like RPC services).
- 8f552c4: Bumped all deps except Parse5.
- 49fe23d: Don't use HTTP keep-alive on text/event-stream responses. Use 'no-store' to disable caching.
- Updated dependencies [8f552c4]
  - @divine/commons@0.4.4
  - @divine/headers@2.0.3
  - @divine/uri@0.4.6

## 0.4.4

### Patch Changes

- a86c4ba: Only `null` will result in NO_CONTENT and not any falsy value.
- Updated dependencies [3a380f8]
- Updated dependencies [601b686]
- Updated dependencies [cbb626b]
- Updated dependencies [04bb5ba]
- Updated dependencies [17668ed]
  - @divine/uri@0.4.5
  - @divine/commons@0.4.3

## 0.4.3

### Patch Changes

- 401e368: Bumped build tools.
- Updated dependencies [401e368]
- Updated dependencies [2865b40]
  - @divine/commons@0.4.2
  - @divine/uri@0.4.4
  - @divine/headers@2.0.2

## 0.4.2

### Patch Changes

- 0c9cce7: Fixed compiler error because of @ts-expect-error in public API.

## 0.4.1

### Patch Changes

- d9ca132: Updated repo and bugs URL for new WSF branding.
- aa74524: Added TSDoc API documentation.
- Updated dependencies [e75b34f]
- Updated dependencies [99362d8]
- Updated dependencies [f7f78a0]
- Updated dependencies [d9ca132]
- Updated dependencies [aa74524]
  - @divine/uri@0.4.3
  - @divine/commons@0.4.1
  - @divine/headers@2.0.1
