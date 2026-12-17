/* eslint-disable @typescript-eslint/no-unused-vars */

import { isAsyncIterable, unblocked } from '@divine/commons';
import { ContentType } from '@divine/headers';
import { BufferParser, EventStreamEvent, Parser } from '@divine/uri';
import { WebError, WebStatus } from './error.ts';
import { concatHeader } from './private/etag.ts';
import { WebArguments, WebFilter, WebFilterBase, WebResource } from './resource.ts';
import { WebResponse, WebResponseHeaders } from './response.ts';
import { PayloadEncoder, PayloadParser } from './service.ts';

/** Request parameters provided to the protected configuration methods in the {@link CORSFilter} helper class. */
export interface CORSFilterParams {
    /** The request arguments. */
    args:     WebArguments;

    /** The potentially CORS-protected resource that was accessed. */
    resource: WebResource;

    /** The response that the potentially CORS-protected {@link WebResource} produced. */
    response: WebResponse;
}

/**
 * A CORS-handling {@link WebFilter} helper class.
 *
 * The implementation is configured/customized by overriding the filter's protected methods: {@link isOriginAllowed},
 * {@link isMethodAllowed}, {@link isHeaderAllowed}, {@link isHeaderExposed}, {@link isCredentialsSupported} and
 * {@link getMaxAge}.
 *
 * By default, all origins, methods and headers are allowed for 10 minutes. Credentials are *not* allowed by default.
 */
export abstract class CORSFilter implements WebFilter {
    private static readonly _excluded = new Set(['cache-control', 'content-language', 'content-type', 'expires', 'last-modified', 'pragma']);

    async filter(next: () => Promise<WebResponse>, args: WebArguments, resource: () => Promise<WebResource>): Promise<WebResponse> {
        const response = await next();
        const exposed  = Object.keys(response.headers); // Read before we add any extra
        const params   = { args, resource: await resource(), response };
        const origin   = args.string('@origin', undefined);

        if (this.isOriginAllowed(origin, params)) {
            const method = args.string('@access-control-request-method', undefined);

            if (method !== undefined && args.request.method === 'OPTIONS') { // Preflight
                const methods = concatHeader(response.headers.allow, method);
                const headers = args.string('@access-control-request-headers', '').toLowerCase().split(/\s*,\s*/);

                response
                    .setHeader('access-control-allow-methods',  methods.filter((h) => this.isMethodAllowed(h, params)).join(', '))
                    .setHeader('access-control-allow-headers',  headers.filter((h) => this.isHeaderAllowed(h, params)).join(', '))
                    .setHeader('access-control-max-age',        this.getMaxAge(params));
                }

            if (this.isCredentialsSupported(params)) {
                response.setHeader('access-control-allow-credentials', 'true');
            }

            response
                .setHeader('access-control-allow-origin',   origin)
                .setHeader('access-control-expose-headers', exposed.filter((h) => this.isHeaderExposed(h, params)).join(', '))
                .setHeader('vary',                          concatHeader(response.headers.vary, 'origin').join(', '));
        }

        return response;
    }

    /**
     * Checks if the given `origin` is allowed to make a CORS request.
     *
     * The CORS specification recommends a server to return {@link WebStatus.FORBIDDEN} if a CORS request is denied. You
     * can do that by throwing a {@link WebError} instead of returning `false`, like this:
     *
     * ```ts
     * protected isOriginAllowed(origin: string | undefined, params: CORSFilterParams): boolean {
     *     if (origin === 'https://example.com') {
     *         return true;
     *     } else {
     *         throw new WebError(WebStatus.FORBIDDEN, `CORS request from origin ${origin} denied.`);
     *     }
     * }
     * ```
     *
     * @param origin The value of the origin header, or undefined if the header was not provided.
     * @param params Request parameters.
     * @returns `true` if the request is allowed, else `false`.
     */
    protected isOriginAllowed(origin: string | undefined, params: CORSFilterParams): boolean {
        return origin !== undefined;
    }

    /**
     * Checks if the given request method should be allowed.
     *
     * @param method Name of method.
     * @param params Request parameters.
     * @returns `true` if the method is allowed, else `false`.
     */
    protected isMethodAllowed(method: string, params: CORSFilterParams): boolean {
        return true;
    }

    /**
     * Checks if the given request header should be allowed.
     *
     * @param header Name of header.
     * @param params Request parameters.
     * @returns `true` if the header is allowed, else `false`.
     */
    protected isHeaderAllowed(header: string, params: CORSFilterParams): boolean {
        return true;
    }

    /**
     * Checks if the given response header should be exposed to the client.
     *
     * @param header Name of header.
     * @param params Request parameters.
     * @returns `true` if the header is exposed, else `false`.
     */
    protected isHeaderExposed(header: string, params: CORSFilterParams): boolean {
        return !CORSFilter._excluded.has(header);
    }

    /**
     * Checks if credentials should be allowed.
     *
     * @param params Request parameters.
     * @returns `true` if credentials should be allowed, else `false`.
     */
    protected isCredentialsSupported(params: CORSFilterParams): boolean {
        return false;
    }

    /**
     * Returns the number of seconds the information provided by the `access-control-allow-methods` and
     * `access-control-allow-headers` headers can be cached.
     *
     * The default for this implementation is 600 seconss or 10 minutes. Note that the default value in the CORS
     * specification, i.e. if no `access-control-max-age` is sent to the client, is just 5 seconds.
     *
     * @param params Request parameters.
     * @returns The number of seconds the client may cache the information.
     */
    protected getMaxAge(params: CORSFilterParams): number {
        return 600;
    }
}

/**
 * A trivial {@link WebFilter} that configures a {@link PayloadParser}/{@link PayloadEncoder} for matching requests.
 *
 * @template Context The type of the WebService context.
 */
export abstract class PayloadSerDesFilter<Context = unknown> extends WebFilterBase<Context> {
    async filter(next: () => Promise<WebResponse>, args: WebArguments, resource: () => Promise<WebResource>): Promise<WebResponse> {
        args.request.setPayloadSerDes(await this.getEncoder(resource), await this.getParser(resource));
        return await next();
    }

    /**
     * Returns the {@link PayloadEncoder} to use. Override to provide a custom encoder.
     *
     * @param resource  A function that returns the resource that this request matched.
     * @returns         The {@link PayloadEncoder} to use, or `undefined` if no custom encoder is provided.
     */
    protected getEncoder(resource: () => Promise<WebResource>): PayloadEncoder | undefined | Promise<PayloadEncoder | undefined> {
        return undefined;
    }

    /**
     * Returns the {@link PayloadParser} to use. Override to provide a custom parser.
     *
     * @param resource  A function that returns the resource that this request matched.
     * @returns         The {@link PayloadParser} to use, or `undefined` if no custom parser is provided.
     */
    protected getParser(resource: () => Promise<WebResource>): PayloadParser | undefined | Promise<PayloadParser | undefined> {
        return undefined;
    }
}

/** A symbol in {@link EventAttributes} representing the media type of the event's `data` field. */
export const EVENT_FORMAT = Symbol('EVENT_FORMAT');

/** A symbol in {@link EventAttributes} representing the event's `id` field. */
export const EVENT_ID = Symbol('EVENT_ID');

/** A symbol in {@link EventAttributes} representing the event's `event` field. */
export const EVENT_TYPE = Symbol('EVENT_TYPE');

/** A symbol in {@link EventAttributes} representing the event's `retry` field. */
export const EVENT_RETRY = Symbol('EVENT_RETRY');

/** Metadata to be transmitted along with a single event by the {@link EventStreamResponse} helper class. */
export interface EventAttributes {
    /** The media type of the event payload. */
    [EVENT_FORMAT]?: ContentType | string;

    /** Used to update the client's last event ID value. */
    [EVENT_ID]?:    string;

    /** A string identifying the type of event described. */
    [EVENT_TYPE]?:  string;

    /** The reconnection time. If the connection to the server is lost, the browser will wait for the specified time before attempting to reconnect. */
    [EVENT_RETRY]?: number;
}

/**
 * Server-Sent Events (SSE) {@link WebResponse} serializer/helper class.
 *
 * @template T The type of events to transmit.
 */
export class EventStreamResponse<T = unknown> extends WebResponse<AsyncGenerator<EventStreamEvent | undefined>> {
    /** How far the response has progressed through its source: not started, streaming, or finished. */
    private _phase: 'idle' | 'running' | 'done' = 'idle';

    private async *_eventStream(source: AsyncIterable<any>, parser: PayloadParser, dataType?: ContentType | string, keepaliveTimeout: number | null = null, signal?: { aborted: boolean }): AsyncGenerator<EventStreamEvent | undefined> {
        const serialize = async (event: any): Promise<string> => {
            const [ stream, ct ] = parser.serialize(event, event[EVENT_FORMAT] ?? dataType);
            const serialized = isAsyncIterable(stream) ? await new BufferParser(ct).parse(stream) : stream;

            return serialized.toString(); // SSE is always UTF-8
        };

        this._phase = 'running';

        try {
            source = keepaliveTimeout === null ? source : unblocked(source, keepaliveTimeout);

            for await (const event of source) {
                if (event === undefined || event === null) {
                    yield event; // Emit keep-alive comment or data line (see EventStreamParser.serialize())
                }
                else {
                    yield { id: event[EVENT_ID], event: event[EVENT_TYPE], retry: event[EVENT_RETRY], data: await serialize(event) };
                }

                if (signal?.aborted) {
                    return;
                }
            }
        } catch (err) {
            if (signal?.aborted) {
                return; // The client is gone (and that's what made the source fail), so there's nobody to tell
            }

            try {
                if (err instanceof WebError) {
                    yield { event: 'error', data: await serialize({ status: err.status, message: err.message }) };
                }
                else {
                    console.error(`Unexpected EventStream error`, err);
                    yield { event: 'error', data: await serialize({ status: WebStatus.INTERNAL_SERVER_ERROR, message: `Unexpected EventStream error` }) };
                }
            } catch (err2) {
                console.error(`Unexpected EventStream serialization error`, err2, err);
                yield { event: 'error', data: String(err2) }; // Inform client of error serialization errors ... as text/plain
            }
        } finally {
            this._phase = 'done';
        }
    }

    /**
     * Converts an `AsyncIterable` into a *Server-Sent Event* response stream.
     *
     * Each object yielded by the `source` generator will be serialized and converted to an SSE event. Symbols from the
     * {@link EventAttributes} interface may be added to transmit event metadata or override the default serialization
     * format. `null` or `undefined` values will result in a comment event.
     *
     * If no value is emitted for `keepaliveTimeout` milliseconds, a comment line will be sent automatically, in order
     * to signal to the client that the server is still alive and the connection is open.
     *
     * Exceptions from the generator will be serialized and sent as events of type `error`.
     *
     * @template T             The type of events to transmit.
     * @param source           The `AsyncIterable` which yields events to transmit.
     * @param dataType         The default format of the individual events.
     * @param headers          Custom response headers to send.
     * @param keepaliveTimeout If specified and not `null`, how often (in milliseconds) to automatically send
     *                         comments/keep-alive lines. Default is `null`.
     * @param signal           An optional `AbortSignal`—or any object with an `aborted` property, really—to stop the
     *                         stream.
     * @param signal.aborted   Stops the stream if true.
     * @param parser           The {@link PayloadParser} to use for serializing the events. Default is {@link Parser}.
     */
    constructor(source: AsyncIterable<T | T & EventAttributes | undefined | null>, dataType?: ContentType | string, headers?: WebResponseHeaders, keepaliveTimeout?: number | null, signal?: { aborted: boolean }, parser: PayloadParser = Parser) {
        super(WebStatus.OK, null, {
            'content-type':      'text/event-stream',
            'connection':        'close',
            'cache-control':     'no-store',
            'content-encoding':  'identity',
            'transfer-encoding': 'identity',
            ...headers
        });

        this.body = this._eventStream(source, parser, dataType, keepaliveTimeout, signal);

        // Closing the response must also close a source that is still open (a PubSub subscription, say)
        const it = source as Partial<AsyncIterator<unknown>>;

        if (typeof it.return === 'function') {
            this.addFinalizer(() => {
                if (this._phase === 'idle') {
                    // Never started, so nothing is in flight and return() settles right away
                    return it.return!();
                } else if (this._phase === 'running') {
                    // A pending next() blocks return() until the next event arrives, which may be never
                    void Promise.resolve().then(() => it.return!()).catch(() => undefined);
                }

                return undefined;
            });
        }
    }
}
