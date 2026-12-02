import { ContentDisposition, ContentType } from '@divine/headers';
import { Parser, FormData, FIELDS, MultiPartData, CacheURI, MimeMessage } from '../../src';
import { Record } from '@divine/commons';

describe('the FormParser class', () => {
    const ct = 'application/x-www-form-urlencoded';

    it('handles empty input', async () => {
        expect.assertions(6);

        const empty = await Parser.parse<FormData>('', ct);
        expect(Object.keys(empty)).toHaveLength(0);
        expect(empty[FIELDS]).toHaveLength(0);

        const qmark = await Parser.parse<FormData>('?', ct);
        expect(Object.keys(qmark)).toHaveLength(0);
        expect(qmark[FIELDS]).toHaveLength(0);

        const delim = await Parser.parse<FormData>('?&&&', ct);
        expect(Object.keys(delim)).toHaveLength(0);
        expect(delim[FIELDS]).toHaveLength(0);
    });

    it('parses query strings', async () => {
        expect.assertions(13);

        const parsed = await Parser.parse<FormData>('?foo&bar=&dupe=1%201&dupe=2+2', ct);
        expect(Object.keys(parsed)).toHaveLength(3);
        expect(parsed[FIELDS]).toHaveLength(4);

        expect(parsed['foo']).toBe('');
        expect(parsed['bar']).toBe('');
        expect(parsed['dupe']).toBe('1 1');

        expect(parsed[FIELDS]?.[0].name).toBe('foo');
        expect(parsed[FIELDS]?.[0].value).toBe('');
        expect(parsed[FIELDS]?.[1].name).toBe('bar');
        expect(parsed[FIELDS]?.[1].value).toBe('');
        expect(parsed[FIELDS]?.[2].name).toBe('dupe');
        expect(parsed[FIELDS]?.[2].value).toBe('1 1');
        expect(parsed[FIELDS]?.[3].name).toBe('dupe');
        expect(parsed[FIELDS]?.[3].value).toBe('2 2');
    });

    it('serializes empty objects', async () => {
        expect.assertions(4);

        const [ empty1 ] = (await Parser.serializeToBuffer({}, ct))
        expect(empty1.toString()).toBe('');

        const [ empty2 ] = (await Parser.serializeToBuffer({ [FIELDS]: undefined }, ct));
        expect(empty2.toString()).toBe('');

        const [ empty3 ] = (await Parser.serializeToBuffer({ [FIELDS]: null }, ct));
        expect(empty3.toString()).toBe('');

        const [ empty4 ] = (await Parser.serializeToBuffer({ [FIELDS]: [] }, ct));
        expect(empty4.toString()).toBe('');
    });

    it('serializes query strings', async () => {
        expect.assertions(3);

        const [ object ] = (await Parser.serializeToBuffer({ 'a': 10, b: 'string & space', c: null, d: undefined, e: [ 'array', 'items'] }, ct))
        expect(object.toString()).toBe('a=10&b=string+%26+space&c=null&d=undefined&e=array%2Citems');

        const formdata: FormData = {
            [FIELDS]: [
                { name: 'a', value: 10 as any },
                { name: 'b', value: 'string & space' },
                { name: 'c', value: null as any },
                { name: 'd', value: undefined as any },
                { name: 'e', value: 'array' },
                { name: 'e', value: 'items' },
            ]
        };

        const [ fields ] = (await Parser.serializeToBuffer({ 'ignored': '10', ...formdata }, ct));
        expect(fields.toString()).toBe('a=10&b=string+%26+space&c=null&d=undefined&e=array&e=items');

        const [ array ] = (await Parser.serializeToBuffer(formdata[FIELDS], ct));
        expect(array.toString()).toBe(fields.toString());
    });
})

const boundary  = 'foobar';
const multipart = `preamble
--${boundary}

Headerless text
--${boundary}
content-type: text/csv;header="present"

name,value
foo,bar
--${boundary}
Content-Type: application/octet-stream
content-disposition: form-data
content-transfer-encoding: base64

SGVsbG8gLW4K
--${boundary}--
epilogue`.replace(/\n/g, '\r\n');

const formdata =`\r
-----------------------------361616418439485539163961981474\r
content-disposition: form-data; name="Filen"; filename="Bia.md"\r
content-type: text/markdown\r
\r
# H1
\r
-----------------------------361616418439485539163961981474--\r
`;

describe('the MultiPartParser class', () => {

    it('decodes & re-encodes multipart data', async () => {
        expect.assertions(8);

        const ct = `multipart/foobar; boundary=${boundary}`;
        const decoded = await Parser.parse<MultiPartData>(multipart, ct);
        expect(decoded[FIELDS]![0].headers).toStrictEqual(Record());
        expect(decoded[FIELDS]![0].value).toBe(`Headerless text`);
        expect(decoded[FIELDS]![1].value).toBeInstanceOf(CacheURI);
        expect(decoded[FIELDS]![2].value).toBeInstanceOf(Buffer);

        expect(await (decoded[FIELDS]![1].value as CacheURI).load()).toStrictEqual([Record({ name: 'foo', value: 'bar' })]);
        expect(await (decoded[FIELDS]![1].value as CacheURI).load('text/csv; header=absent')).toStrictEqual([[ 'name', 'value' ], [ 'foo', 'bar' ]]);

        // The CSV part is a CacheURI, which is streamed and therefore base64-encoded
        const [ encoded1 ] = await Parser.serializeToBuffer(decoded, ct);
        expect(`preamble${encoded1}epilogue`).toBe(multipart
            .replace('Content-Type', 'content-type')
            .replace('"present"', 'present')
            .replace('\r\n\r\nHeaderless text', '\r\ncontent-type: text/plain;charset=utf-8\r\n\r\nHeaderless text')
            .replace('\r\n\r\nname,value\r\nfoo,bar', '\r\ncontent-transfer-encoding: base64\r\n\r\nbmFtZSx2YWx1ZQ0KZm9vLGJhcg==\r\n'));

        const [ encoded2 ] = await Parser.serializeToBuffer(decoded[FIELDS], ct);
        expect(encoded2.toString()).toBe(encoded1.toString());
    });

    it('handles multipart/form-data messages from streams', async () => {
        expect.assertions(2);

        const ct  = 'multipart/form-data; boundary=---------------------------361616418439485539163961981474';
        const uri = CacheURI.create(ct);
        await uri.save(formdata);

        const decoded = await uri.load<MultiPartData>();
        expect(decoded['Filen']).toBeInstanceOf(CacheURI);

        const [ encoded ] = await Parser.serializeToBuffer(decoded, ct);
        expect(encoded.toString()).toBe(formdata.toString());
    });
});

const javamail = `
content-type: text/plain;
	name*=UTF-8''Hall%C3%A5%20d%C3%A4r%20%F0%9F%98%80
content-disposition: inline;
	filename*=UTF-8''Hall%C3%A5%20d%C3%A4r%20%F0%9F%98%80
content-transfer-encoding: binary

Body
`.replace(/\n/g, '\r\n').trimStart();

describe('the MessageParser class', () => {
    it('decodes JavaMail messages correctly', async () => {
        expect.assertions(7);

        const decoded = await Parser.parse<MimeMessage>(javamail, 'message/rfc822');
        expect(decoded.type.type).toBe('text/plain');
        expect(decoded.type.param('name')).toBe('Hallå där 😀');
        expect(decoded.value).toBe('Body\r\n');

        const ct = ContentType.create(decoded.headers['content-type']);
        const cd = ContentDisposition.create(decoded.headers['content-disposition']);

        expect(ct.type).toBe('text/plain');
        expect(ct.param('name')).toBe('Hallå där 😀');

        expect(cd.type).toBe('inline');
        expect(cd.filename).toBe('Hallå där 😀');
    });

    it('rejects header injection but allows valid folding', async () => {
        expect.assertions(3);
        await expect(Parser.serializeToBuffer({ headers: { Subject: 'hello\r\nBcc: victim@example.com' }, value: '' }, 'message/rfc822'))
            .rejects.toThrow(/Invalid control character/);
        await expect(Parser.serializeToBuffer({ headers: { 'Subject\r\nBcc': 'hello' }, value: '' }, 'message/rfc822'))
            .rejects.toThrow(/Invalid header name/);
        const [ folded ] = await Parser.serializeToBuffer({ headers: { Subject: 'hello\r\n\tworld' }, value: '' }, 'message/rfc822');
        expect(folded.toString()).toBe('subject: hello\r\n\tworld\r\ncontent-type: text/plain;charset=utf-8\r\n\r\n');
    });

    it('validates normalized header names and values in pass-through mode', async () => {
        expect.assertions(3);
        const [ normalized ] = await Parser.serializeToBuffer({ headers: { '\u212aey': 'hello' } }, 'message/http');
        expect(normalized.toString()).toBe('key: hello\r\n\r\n');

        await expect(Parser.serializeToBuffer({ headers: { '\u212aey\r\nBcc': 'hello' } }, 'message/http'))
            .rejects.toThrow(/Invalid header name/);
        await expect(Parser.serializeToBuffer({ headers: { '\u212aey': 'hello\r\nBcc: victim@example.com' } }, 'message/http'))
            .rejects.toThrow(/Invalid control character/);
    });

    it('keeps original folds unless the value is encoded or a line is too long', async () => {
        expect.assertions(2);
        const [ encoded ] = await Parser.serializeToBuffer({ headers: { Subject: 'hallå\r\n där' } }, 'message/rfc822');
        const [ refolded ] = await Parser.serializeToBuffer({ headers: { Subject: 'a\r\n ' + 'x '.repeat(500) } }, 'message/rfc822');

        expect(encoded.toString()).toBe('subject: =?UTF-8?Q?hall=C3=A5_d=C3=A4r?=\r\n\r\n');
        expect(refolded.toString().split('\r\n').every((line) => Buffer.byteLength(line) <= 998)).toBe(true);
    });

    it('rejects control characters in header values before encoding', async () => {
        expect.assertions(8);
        for (const value of ['"å\0"', '"å\n"', '"å\x7f"', '"å\\\r"', 'a\u0080b', 'a\u0085b', 'a\u009fb']) {
            await expect(Parser.serializeToBuffer({ headers: { Subject: value } }, 'message/rfc822'))
                .rejects.toThrow(/Invalid control character in subject header value/);
        }

        const [ valid ] = await Parser.serializeToBuffer({ headers: { Subject: 'a\u00a0b' } }, 'message/rfc822');
        expect(valid.toString()).toBe('subject: =?UTF-8?Q?a=C2=A0b?=\r\n\r\n');
    });

    it('retains content type without a body and applies transfer encoding case-insensitively', async () => {
        expect.assertions(2);
        const [ empty ] = await Parser.serializeToBuffer({ headers: { 'Content-Type': 'text/plain' } }, 'message/rfc822');
        const [ encoded ] = await Parser.serializeToBuffer({
            headers: { 'Content-Type': 'text/plain', 'Content-Transfer-Encoding': 'BASE64' },
            value:   'Hello',
        }, 'message/rfc822');

        expect(empty.toString()).toBe('content-type: text/plain\r\n\r\n');
        expect(encoded.toString()).toBe('content-type: text/plain;charset=utf-8\r\ncontent-transfer-encoding: BASE64\r\n\r\nSGVsbG8=\r\n');
    });


    it('passes ASCII values through without decoding encoded-words', async () => {
        expect.assertions(1);
        const from = '=?UTF-8?Q?Caf=C3=A9?= <cafe@example.com>';
        const [ serialized ] = await Parser.serializeToBuffer({ headers: { From: from } }, 'message/rfc822');

        expect(serialized.toString()).toBe(`from: ${from}\r\n\r\n`);
    });

    it('serializes Keywords as separate phrases', async () => {
        expect.assertions(1);
        const [ serialized ] = await Parser.serializeToBuffer({
            headers: { Keywords: 'café, "research, development", plain' },
        }, 'message/rfc822');

        expect(serialized.toString()).toBe('keywords: =?UTF-8?Q?caf=C3=A9?= , "research, development", plain\r\n\r\n');
    });

    const serializeHeaders = async (headers: { [name: string]: string }, type = 'message/rfc822') =>
        (await Parser.serializeToBuffer({ headers }, type))[0].toString().slice(0, -4);

    it('folds only header lines exceeding 998 bytes', async () => {
        expect.assertions(5);
        const value   = 'x'.repeat(989);
        const unicode = 'å\t'.repeat(400);
        const folded  = await serializeHeaders({ Subject: unicode }, 'message/global');

        expect(await serializeHeaders({ Subject: value })).toBe(`subject: ${value}`);
        expect(await serializeHeaders({ Subject: value + ' end' })).toBe(`subject: ${value}\r\n end`);
        expect(folded.replace(/\r\n/g, '')).toBe(`subject: ${unicode}`);
        expect(folded.split('\r\n').every((line) => Buffer.byteLength(line) <= 998)).toBe(true);
        expect(await serializeHeaders({ Subject: 'x'.repeat(998) + ' a b' })).toBe('subject:\r\n ' + 'x'.repeat(998) + '\r\n a b');
    });

    it('always uses Q encoding for headers', async () => {
        expect.assertions(1);
        const [ serialized ] = await Parser.serializeToBuffer({
            headers: { Subject: 'café', 'Content-Transfer-Encoding': 'base64' },
            value:   'Hello',
        }, 'message/rfc822');

        expect(serialized.toString()).toContain('subject: =?UTF-8?Q?caf=C3=A9?=\r\n');
    });

    it('defaults to base64 for non-7bit leaf bodies in email types', async () => {
        expect.assertions(7);
        const text = { 'Content-Type': 'text/plain' };
        const body = async (value: unknown, headers: { [name: string]: string } = text, type = 'message/rfc822') =>
            (await Parser.serializeToBuffer({ headers, value }, type))[0].toString();

        expect(await body('Hello\r\nworld')).toBe('content-type: text/plain;charset=utf-8\r\n\r\nHello\r\nworld');
        expect(await body('Hallå')).toBe('content-type: text/plain;charset=utf-8\r\ncontent-transfer-encoding: base64\r\n\r\nSGFsbMOl');
        expect(await body('a\nb')).toContain('content-transfer-encoding: base64');
        expect(await body('Hallå', { ...text, 'Content-Transfer-Encoding': '8bit' })).toBe('content-type: text/plain;charset=utf-8\r\ncontent-transfer-encoding: 8bit\r\n\r\nHallå');
        expect(await body('Hallå', { ...text, 'Content-Transfer-Encoding': '' })).toBe('content-type: text/plain;charset=utf-8\r\ncontent-transfer-encoding: base64\r\n\r\nSGFsbMOl');

        const parts = [{ headers: text, value: 'Hallå' }];
        expect(await body(parts, { 'Content-Type': 'multipart/mixed; boundary=b' }))
            .toBe('content-type: multipart/mixed;boundary=b\r\n\r\n\r\n--b\r\ncontent-type: text/plain;charset=utf-8\r\ncontent-transfer-encoding: base64\r\n\r\nSGFsbMOl\r\n--b--\r\n');
        expect((await Parser.serializeToBuffer(parts, 'multipart/form-data; boundary=b'))[0].toString())
            .toBe('\r\n--b\r\ncontent-type: text/plain;charset=utf-8\r\n\r\nHallå\r\n--b--\r\n');
    });

    it('encodes non-ASCII values according to the kind of header', async () => {
        expect.assertions(4);
        expect(await serializeHeaders({ To: 'Café <cafe@example.com>, Team: a@x.com;' }))
            .toBe('to: =?UTF-8?Q?Caf=C3=A9?= <cafe@example.com>, Team: a@x.com;');
        expect(await serializeHeaders({ 'Content-Disposition': 'attachment; filename="café.txt"' }))
            .toBe(`content-disposition: attachment;filename=caf_.txt;filename*=utf-8''caf%C3%A9.txt`);
        await expect(serializeHeaders({ 'Message-ID': '<café@example.com>' })).rejects.toThrow(/Non-ASCII characters are not allowed in message-id/);
        expect(await serializeHeaders({ Subject: 'café', From: 'Åsa <åsa@example.se>' }, 'message/global'))
            .toBe('subject: café\r\nfrom: Åsa <åsa@example.se>');
    });

    it('uses HTTP header rules for multipart/form-data parts', async () => {
        expect.assertions(4);
        await expect(serializeHeaders({ Subject: 'a\r\nBcc: victim@example.com' }, 'message/*')).rejects.toThrow(/Invalid control character/);
        await expect(serializeHeaders({ 'Subject\r\nBcc': 'a' }, 'message/http')).rejects.toThrow(/Invalid header name/);
        const disposition = `form-data; name="file"; filename="${'å'.repeat(600)}"`;
        const [ serialized ] = await Parser.serializeToBuffer([{ headers: { 'Content-Disposition': disposition }, value: '' }], 'multipart/form-data; boundary=b');

        expect(serialized.toString()).toBe(`\r\n--b\r\ncontent-disposition: ${disposition}\r\ncontent-type: text/plain;charset=utf-8\r\n\r\n\r\n--b--\r\n`);
        expect(await serializeHeaders({ Subject: 'café\r\n där' }, 'message/*')).toBe('subject: café\r\n där');
    });

    it('uses MIME header rules for multipart types except form-data', async () => {
        expect.assertions(4);
        const headers = { 'Content-Disposition': 'attachment; filename="café.txt"' };
        const [ mixed ] = await Parser.serializeToBuffer([{ headers, value: '' }], 'multipart/mixed; boundary=b');
        const [ unknown ] = await Parser.serializeToBuffer([{ headers, value: '' }], 'multipart/x-custom; boundary=b');

        expect(mixed.toString()).toContain(`content-disposition: attachment;filename=caf_.txt;filename*=utf-8''caf%C3%A9.txt`);
        expect(unknown.toString()).toContain(`content-disposition: attachment;filename=caf_.txt;filename*=utf-8''caf%C3%A9.txt`);
        expect(await serializeHeaders({ Subject: 'café\r\n där' }, 'message/http')).toBe('subject: café\r\n där');
        await expect(Parser.serializeToBuffer([{
            headers: { 'Content-Range': 'bytes 0-10/20 café' },
            value:   '',
        }], 'multipart/byteranges; boundary=b'))
            .rejects.toThrow(/Non-ASCII characters are not allowed in content-range/);
    });

    it('folds long ASCII headers during serialization without encoding', async () => {
        expect.assertions(3);
        const value = 'hello world '.repeat(200);
        const [ serialized ] = await Parser.serializeToBuffer({ headers: { Subject: value } }, 'message/rfc822');
        const header = serialized.toString().slice(0, -4);

        expect(header).toContain('\r\n');
        expect(header.replace(/\r\n/g, '')).toBe(`subject: ${value}`);
        expect(header.split('\r\n').every((line) => Buffer.byteLength(line) <= 998)).toBe(true);
    });
});

