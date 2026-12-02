import { URI } from '@divine/uri';
import '../src/smtp-protocol';

describe('SMTP transfer encodings', () => {
    it.each(['8BIT', 'binary'])('rejects %s transfer encoding on the outer message', async (encoding) => {
        expect.assertions(1);
        const uri = new URI('smtp://127.0.0.1:1/?from=sender%40example.com&to=recipient%40example.com');
        await expect(uri.append({
            headers: { 'content-transfer-encoding': encoding },
            value: 'body',
        }, 'message/rfc822')).rejects.toThrow(`SMTP does not support Content-Transfer-Encoding: ${encoding.toLowerCase()}`);
    });
});

describe('SMTP message data', () => {
    it.each([null, 'raw message', { header: {}, body: 'body' }])('rejects malformed message data %p', async (data) => {
        expect.assertions(1);
        const uri = new URI('smtp://127.0.0.1:1/?from=sender%40example.com&to=recipient%40example.com');
        await expect(uri.append(data, 'message/rfc822')).rejects.toThrow('data must be a MimeMessageLike object');
    });
});
