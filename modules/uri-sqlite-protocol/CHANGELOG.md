# @divine/uri-sqlite-protocol

## 2.0.0-v2.7

### Patch Changes

- 41c8ba0: Export toPrimaryStatus.

## 2.0.0-v2.6

### Major Changes

- bc85c81: Divine WSF is now published as ESM instead of CommonJS.

### Patch Changes

- 17743c0: Bumped deps.
- Updated dependencies [eea057c]
- Updated dependencies [17743c0]
- Updated dependencies [3176600]
- Updated dependencies [bc85c81]
  - @divine/commons@2.0.0-v2.2

## 2.0.0-v2.5

### Patch Changes

- 9626545: Tweak functions signature, func serdes.

## 2.0.0-v2.4

### Patch Changes

- f64b116: Serialize functions. Added toPrimaryStatus().

## 2.0.0-v2.3

### Patch Changes

- 036e909: Cleaner exception handling. Added aggregates which I forgot.

## 2.0.0-v2.2

### Major Changes

- 8de0ae1: uri-sqlite-protocol now uses the native Node SQLite module and supports extensions and user-defined functions.

## 2.0.0-v2.1

### Patch Changes

- afb5c96: Moved referenced types to prod dependencies.

## 2.0.0-v2.0

### Major Changes

- c457bd7: Require NodeJS 22.
- 3391e7d: Renamed DB-reference params count => limit, sort => order. Added totalCount support.

### Minor Changes

- 487ac86: Expose underlying type of DBParams.connectOptions.
- 4d879fc: Bumped deps, including TS.
- 90fe2dc: Bumped deps.

### Patch Changes

- 5c8ba4d: Bumped dev deps (incl. eslint, typescript).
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
- Updated dependencies [5c8ba4d]
- Updated dependencies [b04f74c]
- Updated dependencies [a07c7b5]
  - @divine/uri@2.0.0-v2.0
  - @divine/commons@2.0.0-v2.0

## 1.0.0

### Patch Changes

- Updated dependencies [2ac21e8]
- Updated dependencies [d9cdf40]
  - @divine/uri@0.5.0

## 0.5.1

### Patch Changes

- 093e544: Convert all Uint8Array to Buffer, even if data_type is not exactly 'BLOB'

## 0.5.0

### Minor Changes

- 705ec02: Expose SQLiteConnectOptions to configure number/bigint mode.

### Patch Changes

- 5d0ecd5: Use empty object instead of Params for URIParams and connectOptions.
- Updated dependencies [5d0ecd5]
  - @divine/uri@0.4.9

## 0.4.5

### Patch Changes

- Updated dependencies [537fa7b]
  - @divine/commons@0.5.0
  - @divine/uri@0.4.8

## 0.4.4

### Patch Changes

- 3b145fc: Fix for URI.href being readonly now.
- Updated dependencies [e6c56ed]
- Updated dependencies [a9c9f7b]
- Updated dependencies [7b23f38]
  - @divine/uri@0.4.7

## 0.4.3

### Patch Changes

- 8f552c4: Bumped all deps except Parse5.
- Updated dependencies [8f552c4]
  - @divine/commons@0.4.4
  - @divine/uri@0.4.6

## 0.4.2

### Patch Changes

- ff7f6ce: Bumped better-sqlite3 to 7.5.0.
- 401e368: Bumped build tools.
- Updated dependencies [401e368]
- Updated dependencies [2865b40]
  - @divine/commons@0.4.2
  - @divine/uri@0.4.4

## 0.4.1

### Patch Changes

- d9ca132: Updated repo and bugs URL for new WSF branding.
- Updated dependencies [e75b34f]
- Updated dependencies [99362d8]
- Updated dependencies [f7f78a0]
- Updated dependencies [d9ca132]
- Updated dependencies [aa74524]
  - @divine/uri@0.4.3
  - @divine/commons@0.4.1
