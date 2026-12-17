import { expect } from '@std/expect';
import { describe, it } from 'node:test';
import { Accept, AcceptCharset, AcceptEncoding, AcceptLanguage } from '../src/index.ts';

for (const HeaderClass of [Accept, AcceptCharset, AcceptEncoding, AcceptLanguage]) {
    describe(`the ${HeaderClass.name} class`, () => {
        it('handles empty headers', () => {
            const accept = HeaderClass.create(',foo/bar,,val,');

            expect(accept).toHaveLength(2);
            expect(accept[0].type).toBe('foo/bar');
            expect(accept[1].type).toBe('val');

            expect(HeaderClass.create(undefined)).toBeUndefined();
            expect(HeaderClass.create('')).toHaveLength(0);
            expect(HeaderClass.create(',')).toHaveLength(0);
            expect(HeaderClass.create(' , , ')).toHaveLength(0);
        });
    });
}
