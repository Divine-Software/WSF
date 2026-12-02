declare function require(id: 'util'): { TextDecoder: typeof TextDecoder };

// jsdom does not provide TextDecoder
globalThis.TextDecoder ??= require('util').TextDecoder;
