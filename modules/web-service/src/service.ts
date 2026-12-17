import { asError, escapeRegExp, isAsyncIterable, isReadableStream, Record } from '@divine/commons';
import { ContentType } from '@divine/headers';
import { AuthSchemeError, BasicTypes, Encoder, Finalizable, Parser, StringParams } from '@divine/uri';
import { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'http';
import { Http2ServerRequest, Http2ServerResponse } from 'http2';
import { pipeline } from 'stream';
import { WebError, WebStatus } from './error.ts';
import { EventStreamResponse } from './helpers.ts';
import { WebRequest } from './request.ts';
import { WebArguments, WebErrorHandler, WebFilterCtor, WebResource, WebResourceCtor } from './resource.ts';
import { WebResponse, WebResponseHeaders, WebResponses } from './response.ts';
import { RPC_DEFAULT_KEEPALIVE } from './rpc.ts';
import { WebServer } from './server.ts';

export interface PayloadEncoder {
    /**
     * A custom decoder function that can be used to decode request payloads.
     *
     * @param   stream          The request payload to decode.
     * @param   type            The encoding format.
     * @throws  {EncoderError}  On decoding errors or if the encoding format is not recognized.
     * @returns                 An encoded byte stream.
     */
    decode(stream: AsyncIterable<Buffer>, type: string): AsyncIterable<Buffer>;

    /**
     * A custom encoder function that can be used to encode response payloads.
     *
     * @param   stream          The response payload to encode.
     * @param   type            The encoding format.
     * @throws  {EncoderError}  On encoding errors or if the encoding format is not recognized.
     * @returns                 An encoded byte stream.
     */
    encode(stream: Buffer | AsyncIterable<Buffer>, type: string): AsyncIterable<Buffer>;
}

export interface PayloadParser {
    /**
     * A custom parser function that can be used to parse request payloads.
     *
     * @param   stream         The request payload as an async iterable of buffers.
     * @param   contentType    The content type of the request payload.
     * @throws  {ParserError}  On parser errors or if the media type is not recognized.
     * @returns                The parsed message.
     */
    parse(stream: AsyncIterable<Buffer>, contentType: ContentType | string): Promise<object & Finalizable>;

    /**
     * A custom serializer function that can be used to serialize response payloads.
     *
     * @param   data           The response payload to be serialized.
     * @param   contentType    The content type to use for serialization.
     * @throws  {ParserError}  On serialization errors or if the media type is not recognized.
     * @returns                A tuple containing the serialized payload and the content type.
     */
    serialize(data: BasicTypes, contentType?: ContentType): [Buffer | AsyncIterable<Buffer>, ContentType];
}

/** The WebService configuration properties. */
export interface WebServiceConfig {
    /** Where logs should be sent. Default is the global `console` object. */
    console?:              Partial<Console>;

    /** The threshold, in milliseconds, for when a request will be considered "slow". Default is 1000 ms. */
    slowRequestThreshold?: number;

    /**
     * If not `null`, the interval (in milliseconds) at which to send keep-alive comments for event streams. Default is
     * 10000 ms (10 seconds).
     */
    eventStreamKeepalive?: number | null;

    /**
     * The name of the property holding the error message when a {@link WebError} is converted to a structued
     * {@link WebResponse}. Default is `message`.
     *
     * When an error is caught, it can be converted a JSON object with a single property holding the error message, and
     * the `errorMessageProperty` configuration specifies the name of that property.
     *
     * ```json
     * { "message": "No resource matches the path /foobar" }
     * ```
     */
    errorMessageProperty?: string;

    /** A custom encoder/decoder that can be used instead of the default {@link Encoder}. */
    payloadEncoder?:       PayloadEncoder;

    /** A custom parser/serializer that can be used instead of the default {@link Parser}. */
    payloadParser?:        PayloadParser;

    /** Specifies whether request IDs should be logged autmatically. Default is `true`. */
    logRequestID?:         boolean;

    /**
     * Specifies the default maximum payload size {@link WebRequest.body} should accept, unless an explicit limit is
     * provided in the call. Note that the limit is enforced *after* the request body has been decoded by the
     * {@link payloadEncoder} (after `Content-Encoding` processing) but *before* it is parsed by the
     * {@link payloadParser}. Default is 1,000,000 bytes.
     */
    maxContentLength?:     number;

    /** If not `null`, the request ID will be automatically be returned in this HTTP response header. Default is `null`. */
    returnRequestID?:      string | null;

    /** If `true`, incoming `x-forwarded-for` will be trusted and parsed. Default is `false`. */
    trustForwardedFor?:    boolean;

    /** If `true`, incoming `x-forwarded-host` will be trusted and parsed. Default is `false`. */
    trustForwardedHost?:   boolean;

    /** If `true`, incoming `x-forwarded-proto` will be trusted and parsed. Default is `false`. */
    trustForwardedProto?:  boolean;

    /** If `true`, incoming `x-http-method-override` will be trusted and parsed. Default is `false`. */
    trustMethodOverride?:  boolean;

    /**
     * If not `null`, the HTTP request header containing the request ID. Default is `null`, which means a new request ID
     * will be generated for each incoming request.
     */
    trustRequestID?:       string | null;
}

interface FilterDescriptor<Context> {
    filter: WebFilterCtor<Context>;
    pattern:  RegExp;
}

interface ResourceDescriptor<Context> {
    resource: WebResourceCtor<Context>;
    pattern:  string;
    groups:   number;
}

const ALLOWED_METHODS = /^(HEAD|GET|PUT|POST|PATCH|DELETE|OPTIONS)$/;

function getMethods(obj: any, top = obj): string[] {
    return obj && typeof obj === 'object' && obj !== Object.prototype
        ? Object.getOwnPropertyNames(obj).filter((method) => typeof top[method] === 'function').concat(getMethods(Object.getPrototypeOf(obj), top))
        : [];
}

function regExpParams(match: RegExpExecArray, offset: number, count: number, prefix: string) {
    const params: StringParams = Record();

    for (let i = 1; i <= count; ++i) {
        params[i] = match[offset + i];
    }

    for (const param in match.groups) {
        if (param.startsWith(prefix)) {
            params[param.substr(prefix.length)] = match.groups[param];
        }
    }

    return params;
}
/**
 * A WebService is a collection of registered {@link WebResource | resources}, {@link WebFilter | filters} and an
 * optional {@link WebErrorHandler | error handler} that forms the web application.
 *
 * ## Concepts
 *
 * ### Context
 *
 * When a WebService is created, it can be associated with a custom object called the WebService *context*. This context
 * is passed to the resources and filters as they are constructed and can provide configuration and/or services to the
 * web application.
 *
 * ### Resources
 *
 * A {@link WebResource} is responsible for handling a specific location. It responds to one or more HTTP verbs and
 * produces a {@link WebResponse} once finished. A new instance of the resource class is constructed for each incoming
 * request, ensuring that no state is leaked between requests.
 *
 * Only a single resource will ever match an incoming request.
 *
 * ### Filters
 *
 * Filters are used to modify the behavior of a set of resources. They can be used to handle CORS requests,
 * authentication and authorization, throttling etc. Just like resources, a new instance of the filter will always be
 * constructed for each incoming request.
 *
 * Multiple filters may match an incoming request. They will be processed in the same order as they were added via
 * {@link addFilter} or {@link addFilters}.
 *
 * ### Error handler
 *
 * The error handler acts like a global `catch` block and can be used to produce non-generic error responses in case
 * something is not right.
 *
 * @template Context The type of the `context` property.
 */
export class WebService<Context> {
    /**
     * Utilitiy method to calculate an `Allow` header based on an {@link WebResource}.
     *
     * This method checks what methods are implemented on the provided object and generates a comma-separated list of
     * allowed HTTP methods.
     *
     * @param rsrc             The resource to produce an `Allow` header for.
     * @param methodToVerbMap  An optional mapping of method names to HTTP verbs.
     * @returns                A comma-separated list of allowed HTTP methods.
     */
    public static makeAllowHeader(rsrc: object, methodToVerbMap?: Record<string, string | undefined>): string {
        const methods = getMethods(rsrc).map(m => methodToVerbMap ? methodToVerbMap[m] : m).filter(m => m && ALLOWED_METHODS.test(m));

        if (methods.includes('GET') && !methods.includes('HEAD')) {
            methods.push('HEAD');
        }

        if (!methods.includes('OPTIONS')) {
            methods.push('OPTIONS');
        }

        return methods.sort().join(', ');
    }

    /**
     * Throws a `405 Method Not Allowed` error if the method is recognized, or a `501 Not Implemented` error if not.
     *
     * @param method           The method to reject.
     * @param rsrc             The resource to use for the `Allow` header. See {@link makeAllowHeader}.
     * @param methodToVerbMap  An optional mapping of method names to HTTP verbs, used to generate the `Allow` header.
     */
    public static rejectUnhandledMethod(method: string, rsrc: object, methodToVerbMap?: Record<string, string | undefined>): never {
        if (ALLOWED_METHODS.test(method)) {
            throw new WebError(WebStatus.METHOD_NOT_ALLOWED, `This resource does not handle '${method}' requests.`, {
                allow: WebService.makeAllowHeader(rsrc, methodToVerbMap)
            });
        } else {
            throw new WebError(WebStatus.NOT_IMPLEMENTED, `This server does not understand '${method}' requests.`, {
                allow: WebService.makeAllowHeader(rsrc, methodToVerbMap)
            });
        }
    }

    /** The actual {@link WebServiceConfig} used by this service. */
    public readonly webServiceConfig: Required<WebServiceConfig>;

    /** @returns The {@link WebServer} where this service is currently mounted, or `null`. */
    public get webServer(): WebServer | null {
        return this._webServer;
    }

    private _webServer: WebServer | null = null;
    private _mountPoint = '/';
    private _errorHandler?: WebErrorHandler<Context>;
    private _filters: Array<FilterDescriptor<Context>> = [];
    private _resources: Array<ResourceDescriptor<Context>> = [];
    private _resourcePattern?: RegExp;

    /**
     *
     * @param context The web service's *context*, which will be provided to filter and resource constructors.
     * @param config  The web service configuration.
     */
    constructor(public context: Context, config?: WebServiceConfig) {
        this.webServiceConfig = {
            console:              console,
            slowRequestThreshold: 1_000,
            eventStreamKeepalive: RPC_DEFAULT_KEEPALIVE,
            maxContentLength:     1_000_000,
            errorMessageProperty: 'message',
            payloadEncoder:       Encoder,
            payloadParser:        Parser,
            logRequestID:         true,
            returnRequestID:      null,
            trustForwardedFor:    false,
            trustForwardedHost:   false,
            trustForwardedProto:  false,
            trustMethodOverride:  false,
            trustRequestID:       null,
            ...config
        };
    }

    /** @returns The mount point where this service is mounted. Usually just '/'. */
    get webServiceMountPoint(): string {
        return this._mountPoint;
    }

    /**
     * Called by {@link WebServer.mount} when this WebService is mounted (attached to a WebServer).
     *
     * @param mountPoint The prefix path where this WebService should be mounted.
     * @param webServer  The WebServer this WebService should be mounted on.
     * @returns This WebService.
     */
    protected _mount(mountPoint: string, webServer: WebServer): this {
        if (!mountPoint.startsWith('/') || !mountPoint.endsWith('/')) {
            throw new TypeError(`Mount-point must both start and end with a slash; '${mountPoint}' does not.`);
        } else if (this._webServer !== null) {
            throw new RangeError(`This WebService is already mounted on ${this.webServer}.`);
        }

        this._webServer = webServer;
        this._mountPoint = mountPoint;
        this._resourcePattern = undefined;

        return this;
    }

    /**
     * Called by Called by {@link WebServer.unmount} when this WebService is unmounted.
     *
     * @param webServer  The WebServer this WebService is currently mounted on.
     * @returns This WebService.
     */
    protected _unmount(webServer: WebServer): this {
        if (webServer !== this._webServer) {
            throw new RangeError(`This WebService is mounted on ${this._webServer}, not ${webServer}.`);
        }

        this._webServer = null;
        this._mountPoint = '/';
        this._resourcePattern = undefined;

        return this;
    }

    /**
     * Installs a service-wide error handler.
     *
     * Whenever a resource of filter throws an exception, the error handler is invoked to handle the error. The error
     * handler can either return a {@link WebResponse} or (re-)throw.
     *
     * @param errorHandler The error handler to install, or `undefined` to restore the default behaviour.
     * @returns THis WebService.
     */
    setErrorHandler(errorHandler: WebErrorHandler<Context> | undefined): this {
        this._errorHandler = errorHandler;

        return this;
    }

    /**
     * Registers a single {@link WebFilter | filter}.
     *
     * The filter's {@link WebFilterCtor.path | path} property defines what locations the filter is applicable to.
     *
     * @param filter A filter class to register.
     * @returns This WebService.
     */
    addFilter(filter: WebFilterCtor<Context>): this {
        this._validatePath('WebFilter', filter.path.source);

        this._filters.push({ filter, pattern: null! });
        this._resourcePattern = undefined;

        return this;
    }

    /**
     * Registers multiple {@link WebFilter | filters}.
     *
     * The filters' {@link WebFilterCtor.path | path} properties defines what locations each filter is applicable to.
     *
     * @param filters A sequence of filter classes to register.
     * @returns This WebService.
     */
    addFilters(filters: Iterable<WebFilterCtor<Context>>): this {
        for (const filter of filters) {
            this.addFilter(filter);
        }

        return this;
    }

    /**
     * Registers a single {@link WebResource | resource}.
     *
     * The resource's {@link WebResourceCtor.path | path} property defines what locations the resource is applicable to.
     *
     * @param resource A resource class to register.
     * @returns This WebService.
     */
    addResource(resource: WebResourceCtor<Context>): this {
        const offset  = this._resources.length ? this._resources.length + this._resources[this._resources.length - 1].groups : 1;
        const source  = resource.path.source;
        const match   = RegExp('|' + source).exec('')!;
        const groups  = match.length - 1;
        const pattern = source.replace(/(^|[^\\])(\\\\)*\(\?<([a-zA-Z0-9_]+)>/g, `$1$2(?<_${offset}_$3>`);

        this._validatePath('WebResource', source);

        this._resources[offset] = { resource, groups, pattern };
        this._resourcePattern = undefined;

        return this;
    }

    /**
     * Registers multiple {@link WebResource | resources}.
     *
     * The resources' {@link WebResourceCtor.path | path} properties defines what locations each resource is applicable
     * to.
     *
     * @param resources A sequence of resource classes to register.
     * @returns This WebService.
     */
    addResources(resources: Iterable<WebResourceCtor<Context>>): this {
        for (const resource of resources) {
            this.addResource(resource);
        }

        return this;
    }

    /**
     * Returns a Node.js HTTP request handler as specified by
     * [createServer](https://nodejs.org/api/http.html#httpcreateserveroptions-requestlistener).
     *
     * The request handler will construct a {@link WebRequest} and then invoke {@link dispatchRequest}. The response
     * will then be serialized and sent to the client.
     *
     * @returns A Node.js HTTP request handler for this WebService.
     */
    requestEventHandler(): (req: IncomingMessage | Http2ServerRequest, res: ServerResponse | Http2ServerResponse) => Promise<void> {
        return async (req: IncomingMessage | Http2ServerRequest, res: ServerResponse | Http2ServerResponse) => {
            try {
                await this.handleRequest(new WebRequest(this as WebService<unknown>, req), res);
            } catch (err) {
                this.webServiceConfig.console.error?.(`Unexpected error in requestEventHandler`, err);
            } finally {
                res.end();
            }
        };
    }

    /**
     * Handles a single parsed {@link WebRequest} and writes the resulting {@link WebResponse} to `res`.
     *
     * Subclasses may override this method to wrap the full request lifecycle (including streaming responses and
     * finalizers) in a custom execution context such as a `Fiber`.
     *
     * @param webreq The incoming request.
     * @param res    The Node.js HTTP/1 or HTTP/2 response stream.
     */
    protected async handleRequest(webreq: WebRequest, res: ServerResponse | Http2ServerResponse): Promise<void> {
        webreq.log.info?.(`Begin ${webreq} from ${webreq.remoteUserAgent}`);

        const webres = await this.dispatchRequest(webreq);

        try {
            if (webres.timestamp - webreq.timestamp > this.webServiceConfig.slowRequestThreshold) {
                webreq.log.warn?.(`Slow: ${webreq} from ${webreq.remoteUserAgent} <${webres.timestamp - webreq.timestamp} ms>`);
            }

            const { status, headers, body } = await webres.serialize(webreq);

            if ('stream' in res) { // HTTP/2
                for (const forbidden of [ "connection", "keep-alive", "proxy-connection", "transfer-encoding",  "upgrade" ]) {
                    delete headers[forbidden as keyof WebResponseHeaders];
                }
            }

            (res as ServerResponse).writeHead(status, headers as OutgoingHttpHeaders);

            if (isReadableStream(body)) {
                (res as ServerResponse).flushHeaders?.();
                webreq.log.info?.(`Send ${webres} to ${webreq.remoteUserAgent} <${webres.timestamp - webreq.timestamp} ms>`);
            }

            await new Promise<void>((resolve, reject) => {
                if (body instanceof Buffer) {
                    (res as ServerResponse).write(body, (err) => err ? reject(err) : resolve());
                } else if (body) {
                    pipeline(body, res, (err) => err ? reject(err) : resolve());
                } else {
                    resolve();
                }
            });

            webreq.log.info?.(`Sent ${webres} to ${webreq.remoteUserAgent} <${webres.timestamp - webreq.timestamp}+${Date.now() - webres.timestamp} ms>`);
        } catch (err) {
            webreq.log.warn?.(`${webres} could not be sent to ${webreq.remoteUserAgent}: ${err}`);
        } finally {
            await webres.close();
        }
    }

    /**
     * Dispatches a request to the intended {@link WebResource | resource} and also applies all matching {@link
     * WebFilter | filters}.
     *
     * Errors will also be handled, so this method does not normally throw.
     *
     * @param webreq The HTTP request to handle.
     * @returns An HTTP response to be sent to the client.
     */
    async dispatchRequest(webreq: WebRequest): Promise<WebResponse> {
        let webres: WebResponse;

        try {
            // Compile merged pattern
            if (!this._resourcePattern) {
                this._filters.forEach((filter) => { filter.pattern = RegExp(`^${escapeRegExp(this._mountPoint)}${filter.filter.path.source}`); });
                this._resourcePattern = RegExp(`^${escapeRegExp(this._mountPoint)}(?:${this._resources.filter((r) => !!r).map((r) => `(${r.pattern})`).join('|')})$`);
            }

            // Match incoming request
            const match = this._resourcePattern.exec(webreq.url.pathname);
            const matched = match && Object.keys(this._resources).find((r) => match[Number(r)] !== undefined);

            if (match && matched !== undefined) {
                webres = await this._handleResource(webreq, this._resources[Number(matched)], Number(matched), match);
            } else {
                const resourceNotFound = async () => {
                    throw new WebError(WebStatus.NOT_FOUND, `No resource matches the path '${webreq.url.pathname}'.`);
                };

                webres = await this._handleFilters(webreq, resourceNotFound, resourceNotFound);
            }
        } catch (err) {
            webres = await this._handleException(err, webreq);
        }

        webres.addFinalizer(() => webreq.close());
        return webres;
    }

    private async _handleError(_err: Error | unknown, errorHandler?: WebErrorHandler<Context> | ((err: Error, context: Context) => void)) {
        const err = asError(_err);
        const handled = await errorHandler?.(err, this.context);

        if (handled) {
            return handled;
        }
        else {
            throw err;
        }
    }

    private async _handleException(err: unknown, webreq: WebRequest): Promise<WebResponse> {
        const messageProp = this.webServiceConfig.errorMessageProperty;

        webreq.log.warn?.(`WebRequest failed: ${err}`);

        if (err instanceof WebError) {
            return err.toWebResponse(messageProp);
        }
        else if (err instanceof AuthSchemeError) {
            return new WebResponse(WebStatus.UNAUTHORIZED, { [messageProp]: err.message }, {
                'www-authenticate': err.challenge,
            });
        }
        else {
            webreq.log.debug?.(err);
            return new WebResponse(WebStatus.INTERNAL_SERVER_ERROR, { [messageProp]: 'Unexpected WebService/WebResource error' });
        }
    }

    private async _handleFilters(webreq: WebRequest, resource: () => Promise<WebResource>, resourceHandler: () => Promise<WebResponses>): Promise<WebResponse> {
        const matches = this._filters.map((desc) => ({ ctor: desc.filter, match: desc.pattern.exec(webreq.url.pathname)! })).filter((desc) => desc.match);
        const nextflt = async (): Promise<WebResponse> => {
            let inner: WebResponse | undefined;
            let final: WebResponse | undefined;

            try {
                const active = matches.shift();
                const params = active && new WebArguments(regExpParams(active.match, 0, active.match.length, ''), webreq);
                const result = active
                    ? await new active.ctor(this.context, params!).filter(async () => inner = await nextflt(), params!, resource)
                    : await resourceHandler();

                if (result instanceof WebResponse) {
                    return final = result;
                } else if (isAsyncIterable(result) && !isReadableStream(result)) {
                    return final = new EventStreamResponse(result, undefined, undefined, this.webServiceConfig.eventStreamKeepalive, {
                        get aborted() { return webreq.closing || webreq.aborted; },
                    }, this.webServiceConfig.payloadParser);
                } else {
                    return final = new WebResponse(result !== null ? WebStatus.OK : WebStatus.NO_CONTENT, result);
                }
            } catch (err) {
                try {
                    return final = await this._handleError(err, this._errorHandler);
                }
                catch (err) {
                    return final = await this._handleException(err, webreq);
                }
            } finally {
                if (inner && inner !== final) {
                    await inner.close(); // Explicit close of superceeded response
                }
            }
        };

        return nextflt();
    }

    private async _handleResource(webreq: WebRequest, desc: ResourceDescriptor<Context>, offset: number, match: RegExpExecArray): Promise<WebResponse> {
        let args: WebArguments | undefined;
        let rsrc: WebResource | undefined;

        const createResource = async () => {
            if (!rsrc) {
                args = new WebArguments(regExpParams(match, offset, desc.groups, `_${offset}_`), webreq);
                rsrc = new desc.resource(this.context, args);
                await rsrc.init?.(args);
            }

            return rsrc;
        };

        return this._handleFilters(webreq, createResource, async () => {
            try {
                rsrc = await createResource();

                let method = ALLOWED_METHODS.test(webreq.method) ? (rsrc as any)[webreq.method] as typeof rsrc.default : undefined;

                if (!method && webreq.method === 'HEAD') {
                    // eslint-disable-next-line @typescript-eslint/unbound-method
                    method = rsrc.GET;
                }

                // eslint-disable-next-line @typescript-eslint/unbound-method
                method = method || rsrc.default;

                if (method) {
                    return await method.call(rsrc, args!);
                } else if (webreq.method === 'OPTIONS') {
                    return new WebResponse(WebStatus.OK, null, {
                        allow: WebService.makeAllowHeader(rsrc)
                    });
                } else {
                    WebService.rejectUnhandledMethod(webreq.method, rsrc);
                }
            } catch (err) {
                return await this._handleError(err, (err) => rsrc?.catch?.(err));
            } finally {
                await rsrc?.close?.();
            }
        });
    }

    private _validatePath(cls: string, source: string): void {
        if (source.startsWith('^') || source.endsWith('$')) {
            throw new TypeError(`${cls}.path should not include the start-of-line token ^ or the end-of-line token $.`);
        }

        if (source.startsWith('\\/')) {
            throw new TypeError(`${cls}.path should not include leading slashes.`);
        }
    }
}
