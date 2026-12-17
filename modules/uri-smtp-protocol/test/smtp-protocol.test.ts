import { expect } from '@std/expect';
import { describe, it } from 'node:test';
import { URI } from '@divine/uri';
import '../src/smtp-protocol.ts';

describe('SMTP transfer encodings', () => {
    for (const encoding of ['8BIT', 'binary']) {
        it(`rejects ${encoding} transfer encoding on the outer message`, async () => {
            const uri = new URI('smtp://127.0.0.1:1/?from=sender%40example.com&to=recipient%40example.com');
            await expect(uri.append({
                headers: { 'content-transfer-encoding': encoding },
                value: 'body',
            }, 'message/rfc822')).rejects.toThrow(`SMTP does not support Content-Transfer-Encoding: ${encoding.toLowerCase()}`);
        });
    }
});

describe('SMTP message data', () => {
    for (const data of [null, 'raw message', { header: {}, body: 'body' }]) {
        it(`rejects malformed message data ${JSON.stringify(data)}`, async () => {
            const uri = new URI('smtp://127.0.0.1:1/?from=sender%40example.com&to=recipient%40example.com');
            await expect(uri.append(data, 'message/rfc822')).rejects.toThrow('data must be a MimeMessageLike object');
        });
    }
});
