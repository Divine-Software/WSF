import { expect } from '@std/expect';
import { describe, it } from 'node:test';
import { randomBytes } from 'crypto';
import { Encoder } from '../src/index.ts';

async function* randomChunkSize(source: Buffer) {
    for (let offset = 0; offset < source.length;) {
        const length = Math.min(source.length - offset, Math.round(Math.random() * 1024));

        yield source.slice(offset, offset + length);

        offset += length;
    }
}

async function join(stream: AsyncIterable<Buffer>): Promise<Buffer> {
    const buffers = [];

    for await (const chunk of stream) {
        buffers.push(chunk);
    }

    return Buffer.concat(buffers);
}

describe('the Encoder class', () => {
    const encodings = [
        '7bit',
        '8bit',
        'base64',
        'base64url',
        'binary',
        'br',
        'deflate',
        'gzip',
        'identity',
        'quoted-printable',
        'x-gzip',
    ];

    for (const encoding of encodings) {
        it(`encodes and decodes binary data as ${encoding}`, async () => {
            const data = randomBytes(Math.round(Math.random() * 8192));
            const result = await join(Encoder.decode(Encoder.encode(randomChunkSize(data), encoding), encoding));

            expect(result).toStrictEqual(data);
        });

        it(`encodes and decodes text data as ${encoding}`, async () => {
            const data = Buffer.from(randomBytes(Math.round(Math.random() * 8192)).toString('base64').replace(/\//g, '\r\n').replace(/\+/g, ' '));
            const result = await join(Encoder.decode(Encoder.encode(randomChunkSize(data), encoding), encoding));

            expect(result).toStrictEqual(data);
        });
    }

    it('encodes quoted-printable whitespace', async () => {
        expect(await join(Encoder.encode('',     'quoted-printable'))).toStrictEqual(Buffer.from(''));
        expect(await join(Encoder.encode('\n',   'quoted-printable'))).toStrictEqual(Buffer.from('=0A'));
        expect(await join(Encoder.encode('\r',   'quoted-printable'))).toStrictEqual(Buffer.from('=0D'));
        expect(await join(Encoder.encode('\r\n', 'quoted-printable'))).toStrictEqual(Buffer.from('\r\n'));
    })

    it('decodes quoted-printable whitespace', async () => {
        expect(await join(Encoder.decode('',     'quoted-printable'))).toStrictEqual(Buffer.from(''));
        expect(await join(Encoder.decode('=0A',  'quoted-printable'))).toStrictEqual(Buffer.from('\n'));
        expect(await join(Encoder.decode('=0D',  'quoted-printable'))).toStrictEqual(Buffer.from('\r'));
        expect(await join(Encoder.decode('\r\n', 'quoted-printable'))).toStrictEqual(Buffer.from('\r\n'));
    });

    it('propagates source stream errors through zlib encoders without crashing', async () => {
        async function *failing(): AsyncIterable<Buffer> {
            throw new Error('boom');
        }

        await expect(join(Encoder.encode(failing(), 'gzip'))).rejects.toThrow('boom');
    });
});
