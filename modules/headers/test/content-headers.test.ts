import { expect } from '@std/expect';
import { describe, it } from 'node:test';
import { ContentDisposition } from '../src/index.ts';

describe('the ContentHeader class', () => {
    it('decodes RFC 2231 parameters with TextDecoder', () => {
        expect(new ContentDisposition(`attachment; filename*=utf-8''Hall%C3%A5%20%F0%9F%98%80`).filename).toBe('Hallå 😀');
        expect(new ContentDisposition(`attachment; filename*=koi8-r'ru'%F0%D2%C9%D7%C5%D4`).filename).toBe('Привет');
        expect(new ContentDisposition(`attachment; filename*=utf-8''Hall%E5`).filename).toBe('Hallå');
        expect(new ContentDisposition(`attachment; filename*=x-unknown''Hall%E5`).filename).toBe('Hallå');
    });
});
