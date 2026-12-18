import { expect } from '@std/expect';
import { afterEach, describe, it, mock } from 'node:test';
import { Parser } from '@divine/uri';
import { IncomingHttpHeaders } from 'http';
import { Readable } from 'stream';
import { WebArguments, WebRequest, WebResponse, WebResponseHeaders, WebService, WebStatus } from '../src/index.ts';
import { fakedReq } from './test-utils.ts';

async function dispatchRequest<T>(ws: WebService<T>, request: WebRequest) {
    return (await ws.dispatchRequest(request)).serialize(request);
}

describe('the WebService dispatcher', () => {
    afterEach(() => mock.restoreAll());

    const ws = new WebService('context')
    .addResource(class {
        static path = /default/;

        constructor(context: string, args: WebArguments) {
            expect(args.request.url.href).toBe('http://localhost/default?foo');
            expect(context).toBe('context');
        }

        async default(args: WebArguments) {
            return `default ${args.request.method}`;
        }
    })
    .addResource(class {
        static path = /options/;

        async OPTIONS(args: WebArguments) {
            expect(args.request.method).toBe('OPTIONS');
            return `options ${args.request.method}`;
        }
    })
    .addResource(class {
        static path = /other/;

        async GET() {
            return null;
        }
    });

    it('dispatches custom HTTP verbs to the default handler', async () => {
        const r1 = await dispatchRequest(ws, fakedReq('X-SPECIAL', '/default?foo'));
        expect(r1.status).toBe(WebStatus.OK);
        expect(r1.body!.toString()).toBe('default X-SPECIAL');
    });

    it('dispatches OPTIONS to the options handler', async () => {
        const r2 = await dispatchRequest(ws, fakedReq('OPTIONS', '/options'));
        expect(r2.status).toBe(WebStatus.OK);
        expect(r2.body!.toString()).toBe('options OPTIONS');
    });

    it('handles OPTIONS automatically if there is no options handler', async () => {
        const r3 = await dispatchRequest(ws, fakedReq('OPTIONS', '/other'));
        expect(r3.status).toBe(WebStatus.OK);
        expect(r3.body).toBeNull();
        expect(r3.headers['allow']).toBe('GET, HEAD, OPTIONS');
    });

    it('rejects with 405 if handler is missing', async () => {
        mock.method(console, 'warn', () => void 0);

        expect((await dispatchRequest(ws, fakedReq('POST', '/options'))).status).toBe(WebStatus.METHOD_NOT_ALLOWED);
    });

    it('rejects with 501 if method is unknown', async () => {
        mock.method(console, 'warn', () => void 0);

        expect((await dispatchRequest(ws, fakedReq('FOOBAR', '/options'))).status).toBe(WebStatus.NOT_IMPLEMENTED);
    });
});

describe(`a WebService's resources`, () => {
    async function *stream() {
        yield "A";
        yield "B";
    }

    const ws = new WebService('context')
        .addResource(class {
            static path = /GET\/(?<obj_id>\d)/;
            private _digit: number;

            constructor(_context: string, args: WebArguments) {
                expect(args.string('$1') === args.string('$obj_id')).toBe(true);
                this._digit = args.number('$1');
            }

            async GET(args: WebArguments) {
                expect(args.string('$1') === args.string('$obj_id')).toBe(true);

                switch (this._digit) {
                    case 0: return null;
                    case 1: return '1';
                    case 2: return [2n];
                    case 3: return { value: 3 };
                    case 4: return new WebResponse(WebStatus.ACCEPTED, null);
                    case 5: return new WebResponse(WebStatus.ACCEPTED, 'five', { etag: 'V'}).setHeader('Custom-Header', 'v');
                    case 6: return stream();
                    case 7: return Readable.from(stream());
                    case 8: return ['Å', 'Ä', 'Ö'];
                    case 9: return { foo: ['bar', 'baz'] };
                    default: return 'default';
                }
            }
        });

    it('returns 204 for null repsonses (GET)', async () => {
        const r = await dispatchRequest(ws, fakedReq('GET', '/GET/0'));
        expect(r.status).toBe(WebStatus.NO_CONTENT);
        expect(r.body).toBeNull();
    });

    it('returns 204 for null repsonses (HEAD)', async () => {
        const r = await dispatchRequest(ws, fakedReq('HEAD', '/GET/0'));
        expect(r.status).toBe(WebStatus.NO_CONTENT);
        expect(r.body).toBeNull();
    });

    it('returns strings as text/plain', async () => {
        const r = await dispatchRequest(ws, fakedReq('GET', '/GET/1'));
        expect(r.status).toBe(WebStatus.OK);
        expect(r.body!.toString()).toBe('1');
        expect(r.headers['content-type']?.toString()).toBe('text/plain;charset=utf-8');
    });

    it('returns arrays as application/json', async () => {
        const r = await dispatchRequest(ws, fakedReq('GET', '/GET/2'));
        expect(r.status).toBe(WebStatus.OK);
        expect(r.body!.toString()).toBe(JSON.stringify([2]));
        expect(r.headers['content-type']?.toString()).toBe('application/json');
    });

    it('returns objects as application/json', async () => {
        const r = await dispatchRequest(ws, fakedReq('GET', '/GET/3'));
        expect(r.status).toBe(WebStatus.OK);
        expect(r.body!.toString()).toBe("{\"value\":3.0}");
        expect(r.headers['content-type']?.toString()).toBe('application/json');
    })

    it('can return 202 with no body', async () => {
        const r4 = await dispatchRequest(ws, fakedReq('GET', '/GET/4'));
        expect(r4.status).toBe(WebStatus.ACCEPTED);
        expect(r4.body).toBeNull();
    });

    it('can return 202 with body and standard and custom headers', async () => {
        const r = await dispatchRequest(ws, fakedReq('GET', '/GET/5'));
        expect(r.status).toBe(WebStatus.ACCEPTED);
        expect(r.body!.toString()).toBe('five');
        expect(r.headers['etag']).toMatch(/"V~.*"/);
        expect(r.headers['custom-header' as keyof WebResponseHeaders]).toBe('v');
    });

    it('returns 404 or 405 if no resource matches', async () => {
        mock.method(console, 'warn', () => void 0);

        expect((await dispatchRequest(ws, fakedReq('POST', '/GET/1'))).status).toBe(WebStatus.METHOD_NOT_ALLOWED);
        expect((await dispatchRequest(ws, fakedReq('GET', '/GET/)'))).status).toBe(WebStatus.NOT_FOUND);
        expect((await dispatchRequest(ws, fakedReq('GET', '/GET/A'))).status).toBe(WebStatus.NOT_FOUND);
        expect((await dispatchRequest(ws, fakedReq('GET', '/GET/10'))).status).toBe(WebStatus.NOT_FOUND);
    });

    it('returns AsyncIterable as SSE', async () => {
        const r = await dispatchRequest(ws, fakedReq('GET', '/GET/6'));
        expect(r.body).toBeInstanceOf(Readable);
        expect((await Parser.serializeToBuffer(r.body))[0].toString()).toBe('data: A\n\ndata: B\n\n');
    });

    it('returns ReadableStream as-is', async () => {
        const r = await dispatchRequest(ws, fakedReq('GET', '/GET/7'));
        expect(r.body).toBeInstanceOf(Readable);
        expect((await Parser.serializeToBuffer(r.body))[0].toString()).toBe('AB');
    });

    it('negotiates content charset correctly', async () => {
        const r = (headers: IncomingHttpHeaders) => dispatchRequest(ws, fakedReq('GET', '/GET/8', headers));
        expect((await r({accept: 'text/plain'})).body).toStrictEqual(Buffer.from('Å,Ä,Ö'));
        expect((await r({accept: 'text/plain;charset=latin1'})).body).toStrictEqual(Buffer.from('Å,Ä,Ö', 'latin1'));
        expect((await r({accept: 'text/plain', 'accept-charset': 'utf-8;q=.5, latin1'})).body).toStrictEqual(Buffer.from('Å,Ä,Ö', 'latin1'));
        expect((await r({accept: 'text/plain', 'accept-charset': 'utf-8;q=.5, foobar'})).body).toStrictEqual(Buffer.from('Å,Ä,Ö'));
        expect((await r({accept: 'text/plain', 'accept-charset': 'utf-8;q=.0, foobar'})).body).toStrictEqual(Buffer.from('Cannot provide a response as text/plain [utf-8;q=.0, foobar]'));
        expect((await r({accept: 'text/plain', 'accept-charset': 'utf-8;q=.0, foobar'})).status).toBe(WebStatus.NOT_ACCEPTABLE);
    });

    it('negotiates content-type correctly', async () => {
        const r = (headers: IncomingHttpHeaders) => dispatchRequest(ws, fakedReq('GET', '/GET/9', headers));
        expect((await r({})).body).toStrictEqual(Buffer.from('{"foo":["bar","baz"]}'));
        expect((await r({'accept': 'application/toml;q=0.6,application/yaml;q=0.5'})).body).toStrictEqual(Buffer.from('foo = [ "bar", "baz" ]\n'));
        expect((await r({'accept': 'application/toml;q=0.4,application/yaml;q=0.5'})).body).toStrictEqual(Buffer.from('foo:\n  - bar\n  - baz\n'));
    });

    it('negotiates error responses and falls back to default serialization when Accept cannot be satisfied', async () => {
        mock.method(console, 'warn', () => void 0);

        const yamlErr = await dispatchRequest(ws, fakedReq('GET', '/GET/missing', {
            accept: 'text/event-stream, application/yaml;q=0.9',
        }));
        expect(yamlErr.status).toBe(WebStatus.NOT_FOUND);
        expect(yamlErr.headers['content-type']).toMatch(/^application\/yaml/);
        expect(yamlErr.body).toStrictEqual(Buffer.from("message: No resource matches the path '/GET/missing'.\n"));

        const jsonFallback = await dispatchRequest(ws, fakedReq('GET', '/GET/missing', {
            accept: 'text/event-stream',
        }));
        expect(jsonFallback.status).toBe(WebStatus.NOT_FOUND);
        expect(jsonFallback.headers['content-type']).toBe('application/json');
        expect(jsonFallback.body).toStrictEqual(Buffer.from(JSON.stringify({ message: "No resource matches the path '/GET/missing'." })));
    });
});
