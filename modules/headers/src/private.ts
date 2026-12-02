/* eslint-disable jsdoc/require-jsdoc */

export function Record(): { [k: string]: any; } {
    return Object.create(null, {
        // eslint-disable-next-line @typescript-eslint/unbound-method
        [Symbol.toPrimitive]: { value: Object.prototype.toString },
        [Symbol.toStringTag]: { value: 'Record' }
    });
}

/**
 * Decodes a binary string (one byte per char) using `TextDecoder`, falling back to Latin 1.
 *
 * @param charset The charset to decode from.
 * @param binary  The bytes to decode, as a binary string.
 * @returns       The decoded string, or `binary` as-is if the charset is unknown or the data invalid.
 */
export function decodeCharset(charset: string, binary: string): string {
    try {
        return new TextDecoder(charset, { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
    }
    catch {
        return binary; // Assume Latin 1
    }
}
