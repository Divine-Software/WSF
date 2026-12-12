import { FairSemaphore, KeyedPool, PubSub, RateLimiter, Semaphore } from '@divine/synchronization';
import { EventEmitter } from 'events';
import { ConcurrencyLimitFilter, FairConcurrencyLimitFilter, RateLimitFilter, RateLimitHandle, WebArguments, WebError, WebFilterBase, WebRequest, WebResourceBase, WebResponse, WebResponseHeaders, WebService, WebStatus } from '../src';
import { fakedReq } from './test-utils';

async function dispatchRequest<T>(ws: WebService<T>, request: WebRequest) {
    return (await ws.dispatchRequest(request)).serialize(request);
}

describe('RateLimitFilter', () => {
    const limiters: RateLimiter<any>[] = [];

    function makeLimiter<K = string>(limit: number, period: number): RateLimiter<K> {
        const limiter = new RateLimiter<K>({ limit, period });
        limiters.push(limiter);
        return limiter;
    }

    afterEach(() => {
        for (const limiter of limiters.splice(0)) {
            limiter.close();
        }
    });

    it('enforces per-key limits and returns 429 with Retry-After', async () => {
        expect.assertions(7);
        jest.spyOn(console, 'warn').mockImplementation(() => void 0);

        const limiter = makeLimiter(2, 10_000);
        const ws = new WebService({ limiter })
            .addFilter(class extends RateLimitFilter<{ limiter: RateLimiter }> {
                static path = /api/;

                protected override getLimiter() {
                    return this.context.limiter;
                }
            })
            .addResource(class {
                static path = /api/;

                async GET() {
                    return 'ok';
                }
            });

        const r1 = await dispatchRequest(ws, fakedReq('GET', '/api'));
        const r2 = await dispatchRequest(ws, fakedReq('GET', '/api'));
        const r3 = await dispatchRequest(ws, fakedReq('GET', '/api'));

        expect(r1.status).toBe(WebStatus.OK);
        expect(r2.status).toBe(WebStatus.OK);
        expect(r3.status).toBe(WebStatus.TOO_MANY_REQUESTS);
        expect(Number(r3.headers['retry-after'])).toBeGreaterThanOrEqual(1);

        // A request from a different remote address has its own quota
        const otherReq = fakedReq('GET', '/api');
        (otherReq as { remoteAddress: string }).remoteAddress = 'other:1234';
        const r4 = await dispatchRequest(ws, otherReq);

        expect(r4.status).toBe(WebStatus.OK);
        expect(r4.body!.toString()).toBe('ok');
        expect(r3.body!.toString()).toContain('Too many requests.');
    });

    it('bypasses rate limiting when getLimiter or getKey returns undefined', async () => {
        expect.assertions(3);

        const limiter = makeLimiter(1, 10_000);
        const ws = new WebService({ limiter })
            .addFilter(class extends RateLimitFilter<{ limiter: RateLimiter }> {
                static path = /bypass/;

                protected override getLimiter() {
                    return this.args.request.method === 'OPTIONS' ? undefined : this.context.limiter;
                }

                protected override getKey() {
                    return this.args.string('@x-skip', null) ? undefined : this.args.request.remoteAddress;
                }
            })
            .addResource(class {
                static path = /bypass/;

                async GET() {
                    return 'ok';
                }
            });

        expect((await dispatchRequest(ws, fakedReq('OPTIONS', '/bypass'))).status).toBe(WebStatus.OK);
        expect((await dispatchRequest(ws, fakedReq('GET', '/bypass', { 'x-skip': '1' }))).status).toBe(WebStatus.OK);
        expect((await dispatchRequest(ws, fakedReq('GET', '/bypass'))).status).toBe(WebStatus.OK);
    });

    it('refunds quota when shouldRefund returns true', async () => {
        expect.assertions(5);
        jest.spyOn(console, 'warn').mockImplementation(() => void 0);

        const limiter = makeLimiter(1, 10_000);
        const ws = new WebService({ limiter })
            .addFilter(class extends RateLimitFilter<{ limiter: RateLimiter }> {
                static path = /login/;

                protected override getLimiter() {
                    return this.context.limiter;
                }

                protected override shouldRefund(response: WebResponse) {
                    return response.status < 400;
                }
            })
            .addResource(class {
                static path = /login/;

                async POST(args: WebArguments) {
                    if (args.string('@x-ok', null) !== '1') {
                        throw new WebError(WebStatus.UNAUTHORIZED, 'Bad credentials.');
                    }

                    return 'logged in';
                }
            });

        // Successful logins refund quota, so repeated successes are allowed
        expect((await dispatchRequest(ws, fakedReq('POST', '/login', { 'x-ok': '1' }))).status).toBe(WebStatus.OK);
        expect((await dispatchRequest(ws, fakedReq('POST', '/login', { 'x-ok': '1' }))).status).toBe(WebStatus.OK);

        // Failed login consumes the single token
        expect((await dispatchRequest(ws, fakedReq('POST', '/login'))).status).toBe(WebStatus.UNAUTHORIZED);

        // Next attempt is rate-limited even with valid credentials
        const limited = await dispatchRequest(ws, fakedReq('POST', '/login', { 'x-ok': '1' }));
        expect(limited.status).toBe(WebStatus.TOO_MANY_REQUESTS);
        expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    });

    it('supports customizing allowed and limited responses in toWebResponse()', async () => {
        expect.assertions(4);

        const limiter = makeLimiter(2, 10_000);
        const ws = new WebService({ limiter })
            .addFilter(class extends RateLimitFilter<{ limiter: RateLimiter }> {
                static path = /custom/;

                protected override getLimiter() {
                    return this.context.limiter;
                }

                protected override toWebResponse(response: WebResponse | undefined, limit: RateLimitHandle) {
                    if (response) {
                        return response.setHeader('x-ratelimit-remaining', limit.remaining);
                    } else {
                        return new WebResponse(WebStatus.TOO_MANY_REQUESTS, 'slow down').setHeader('x-ratelimit-remaining', 0);
                    }
                }
            })
            .addResource(class {
                static path = /custom/;

                async GET() {
                    return 'ok';
                }
            });

        const r1 = await dispatchRequest(ws, fakedReq('GET', '/custom'));
        await dispatchRequest(ws, fakedReq('GET', '/custom'));
        const r3 = await dispatchRequest(ws, fakedReq('GET', '/custom'));

        expect(r1.headers['x-ratelimit-remaining' as keyof WebResponseHeaders]).toBe('1');
        expect(r3.status).toBe(WebStatus.TOO_MANY_REQUESTS);
        expect(r3.body!.toString()).toBe('slow down');
        expect(r3.headers['x-ratelimit-remaining' as keyof WebResponseHeaders]).toBe('0');
    });

    it('waits for quota when getTimeout > 0 and aborts if the client disconnects', async () => {
        expect.assertions(4);
        jest.spyOn(console, 'warn').mockImplementation(() => void 0);
        jest.spyOn(console, 'debug').mockImplementation(() => void 0);

        const limiter = makeLimiter(1, 50);
        const ws = new WebService({ limiter })
            .addFilter(class extends RateLimitFilter<{ limiter: RateLimiter }> {
                static path = /wait/;

                protected override getLimiter() {
                    return this.context.limiter;
                }

                protected override getTimeout() {
                    return 5_000;
                }
            })
            .addResource(class {
                static path = /wait/;

                async GET() {
                    return 'ok';
                }
            });

        // First succeeds immediately; second waits ~50ms for refill and succeeds
        expect((await dispatchRequest(ws, fakedReq('GET', '/wait'))).status).toBe(WebStatus.OK);
        expect((await dispatchRequest(ws, fakedReq('GET', '/wait'))).status).toBe(WebStatus.OK);

        // Now test disconnect abort on a long-period limiter
        const slowLimiter = makeLimiter(1, 60_000);
        const slowWs = new WebService({ limiter: slowLimiter })
            .addFilter(class extends RateLimitFilter<{ limiter: RateLimiter }> {
                static path = /slow/;

                protected override getLimiter() {
                    return this.context.limiter;
                }

                protected override getTimeout() {
                    return 30_000;
                }
            })
            .addResource(class {
                static path = /slow/;

                async GET() {
                    return 'ok';
                }
            });

        expect((await dispatchRequest(slowWs, fakedReq('GET', '/slow'))).status).toBe(WebStatus.OK);

        const req = fakedReq('GET', '/slow');
        const emitter = new EventEmitter();
        Object.assign(req.incomingMessage, {
            once: emitter.once.bind(emitter),
            off:  emitter.off.bind(emitter),
        });

        const pending = dispatchRequest(slowWs, req);
        setTimeout(() => emitter.emit('aborted'), 10);

        const abortedRes = await pending;
        expect(abortedRes.status).toBe(WebStatus.INTERNAL_SERVER_ERROR);
    });
});

describe('ConcurrencyLimitFilter', () => {
    it('holds Semaphore permits until response.close() and rejects excess with 429', async () => {
        expect.assertions(6);
        jest.spyOn(console, 'warn').mockImplementation(() => void 0);

        const sem = new Semaphore(1);
        const ws  = new WebService({ sem })
            .addFilter(class extends ConcurrencyLimitFilter<{ sem: Semaphore }> {
                static path = /stream/;

                protected override getLimiter() {
                    return this.context.sem;
                }
            })
            .addResource(class {
                static path = /stream/;

                async GET() {
                    return 'ok';
                }
            });

        // First request succeeds; permit remains held until r1.close()
        const r1 = await dispatchRequest(ws, fakedReq('GET', '/stream'));
        expect(r1.status).toBe(WebStatus.OK);
        expect(sem.value).toBe(0);

        // Second concurrent request is rejected with 429 while r1 is still open
        const r2 = await dispatchRequest(ws, fakedReq('GET', '/stream'));
        expect(r2.status).toBe(WebStatus.TOO_MANY_REQUESTS);

        // Closing r1 (even twice) releases the permit exactly once
        await r1.close();
        await r1.close();
        expect(sem.value).toBe(1);

        // Next request succeeds
        const r3 = await dispatchRequest(ws, fakedReq('GET', '/stream'));
        expect(r3.status).toBe(WebStatus.OK);
        await r3.close();
        expect(sem.value).toBe(1);
    });

    it('limits per key with KeyedPool<string, Semaphore> and releases pool entries on close()', async () => {
        expect.assertions(6);
        jest.spyOn(console, 'warn').mockImplementation(() => void 0);

        const pool = new KeyedPool((_key: string) => new Semaphore(1));
        const ws   = new WebService({ pool })
            .addFilter(class extends ConcurrencyLimitFilter<{ pool: KeyedPool<string, Semaphore> }> {
                static path = /events/;

                protected override getLimiter() {
                    return this.context.pool;
                }

                protected override getKey() {
                    return this.args.string('@x-user', null) ?? undefined;
                }
            })
            .addResource(class {
                static path = /events/;

                async GET() {
                    return 'event';
                }
            });

        // User A takes its single slot
        const a1 = await dispatchRequest(ws, fakedReq('GET', '/events', { 'x-user': 'alice' }));
        expect(a1.status).toBe(WebStatus.OK);

        // User A's second concurrent request is rejected; User B succeeds; missing key bypasses
        const a2 = await dispatchRequest(ws, fakedReq('GET', '/events', { 'x-user': 'alice' }));
        const b1 = await dispatchRequest(ws, fakedReq('GET', '/events', { 'x-user': 'bob' }));
        const bypass = await dispatchRequest(ws, fakedReq('GET', '/events'));

        expect(a2.status).toBe(WebStatus.TOO_MANY_REQUESTS);
        expect(b1.status).toBe(WebStatus.OK);
        expect(bypass.status).toBe(WebStatus.OK);
        expect(pool.size).toBe(2);

        await a1.close();
        await b1.close();
        await new Promise((r) => setImmediate(r));
        expect(pool.size).toBe(0);
    });

    it('waits when getTimeout > 0 and aborts if the client disconnects', async () => {
        expect.assertions(3);
        jest.spyOn(console, 'warn').mockImplementation(() => void 0);
        jest.spyOn(console, 'debug').mockImplementation(() => void 0);

        const sem = new Semaphore(1);
        const ws  = new WebService({ sem })
            .addFilter(class extends ConcurrencyLimitFilter<{ sem: Semaphore }> {
                static path = /wait/;

                protected override getLimiter() {
                    return this.context.sem;
                }

                protected override getTimeout() {
                    return 5_000;
                }
            })
            .addResource(class {
                static path = /wait/;

                async GET() {
                    return 'ok';
                }
            });

        const r1 = await dispatchRequest(ws, fakedReq('GET', '/wait'));
        const r2Promise = dispatchRequest(ws, fakedReq('GET', '/wait'));
        setTimeout(() => void r1.close(), 15);

        const r2 = await r2Promise;
        expect(r2.status).toBe(WebStatus.OK);

        // While r2 holds the permit, a waiting request aborts on disconnect
        const req = fakedReq('GET', '/wait');
        const emitter = new EventEmitter();
        Object.assign(req.incomingMessage, {
            once: emitter.once.bind(emitter),
            off:  emitter.off.bind(emitter),
        });

        const pending = dispatchRequest(ws, req);
        setTimeout(() => emitter.emit('aborted'), 15);

        expect((await pending).status).toBe(WebStatus.INTERNAL_SERVER_ERROR);
        await r2.close();
        expect(sem.value).toBe(1);
    });

    it('supports bypassing, custom toWebResponse() with value, default getKey(), and pre-aborted requests', async () => {
        expect.assertions(8);
        jest.spyOn(console, 'warn').mockImplementation(() => void 0);
        jest.spyOn(console, 'debug').mockImplementation(() => void 0);

        const pool = new KeyedPool((_key: string) => new Semaphore(1));
        const values: number[] = [];
        const ws = new WebService({ pool })
            .addFilter(class extends ConcurrencyLimitFilter<{ pool: KeyedPool<string, Semaphore> }> {
                static path = /opts/;

                protected override getLimiter() {
                    return this.args.string('@x-bypass', null) ? undefined : this.context.pool;
                }

                protected override getTimeout() {
                    return this.args.number('@x-timeout', 0);
                }

                protected override toWebResponse(response: WebResponse | undefined, value: number) {
                    values.push(value);

                    if (!response) {
                        return new WebResponse(WebStatus.TOO_MANY_REQUESTS, `busy:${value}`);
                    } else if (this.args.string('@x-plain', null)) {
                        return 'plain';
                    } else {
                        return response;
                    }
                }
            })
            .addResource(class {
                static path = /opts/;

                async GET() {
                    return 'ok';
                }
            });

        // Bypass when getLimiter() returns undefined
        expect((await dispatchRequest(ws, fakedReq('GET', '/opts', { 'x-bypass': '1' }))).status).toBe(WebStatus.OK);

        // Plain non-WebResponse return from toWebResponse() releases permit immediately
        const plain = await dispatchRequest(ws, fakedReq('GET', '/opts', { 'x-plain': '1' }));
        expect(plain.body!.toString()).toBe('plain');
        await new Promise((r) => setImmediate(r));
        expect(pool.size).toBe(0);

        // Default getKey() (remoteAddress) + custom toWebResponse(undefined, value)
        const held = await dispatchRequest(ws, fakedReq('GET', '/opts'));
        const busy = await dispatchRequest(ws, fakedReq('GET', '/opts'));
        expect(busy.status).toBe(WebStatus.TOO_MANY_REQUESTS);
        expect(busy.body!.toString()).toBe('busy:0');
        expect(values).toEqual([0, 0, 0]);

        // Pre-aborted request rejects immediately via WebRequest.signal
        const abortedReq = fakedReq('GET', '/opts', { 'x-timeout': '5000' });
        Object.assign(abortedReq.incomingMessage, { aborted: true });
        expect(abortedReq.signal.aborted).toBe(true);
        expect((await dispatchRequest(ws, abortedReq)).status).toBe(WebStatus.INTERNAL_SERVER_ERROR);

        await held.close();
    });

    it('closes inner WebResponse and releases permits when an outer filter throws or replaces it', async () => {
        expect.assertions(6);
        jest.spyOn(console, 'warn').mockImplementation(() => void 0);

        const pool = new KeyedPool((_key: string) => new Semaphore(1));
        const ws = new WebService({ pool })
            .addFilter(class extends WebFilterBase<{ pool: KeyedPool<string, Semaphore> }> {
                static path = /outer/;

                async filter(next: () => Promise<WebResponse>) {
                    await next();

                    if (this.args.string('@x-mode', null) === 'throw') {
                        throw new WebError(WebStatus.FORBIDDEN, 'Blocked by outer filter');
                    } else {
                        return new WebResponse(WebStatus.ACCEPTED, 'replaced');
                    }
                }
            })
            .addFilter(class extends ConcurrencyLimitFilter<{ pool: KeyedPool<string, Semaphore> }> {
                static path = /outer/;

                protected override getLimiter() {
                    return this.context.pool;
                }
            })
            .addResource(class {
                static path = /outer/;

                async GET() {
                    return 'ok';
                }
            });

        const thrown = await dispatchRequest(ws, fakedReq('GET', '/outer', { 'x-mode': 'throw' }));
        expect(thrown.status).toBe(WebStatus.FORBIDDEN);
        await new Promise((r) => setImmediate(r));
        expect(pool.size).toBe(0);

        const replaced = await dispatchRequest(ws, fakedReq('GET', '/outer', { 'x-mode': 'replace' }));
        expect(replaced.status).toBe(WebStatus.ACCEPTED);
        expect(replaced.body!.toString()).toBe('replaced');
        await new Promise((r) => setImmediate(r));
        expect(pool.size).toBe(0);

        // Pre-closed/destroyed socket (with aborted=false) yields an already-aborted WebRequest.signal
        const closedReq = fakedReq('GET', '/outer');
        Object.assign(closedReq.incomingMessage, { aborted: false, socket: { closed: true, destroyed: true } });
        expect(closedReq.signal.aborted).toBe(true);
    });

    it('keeps WebRequest.signal armed until webres.close(), which also aborts it', async () => {
        expect.assertions(7);

        const pubsub = new PubSub<string>(10);
        const ws     = new WebService({ pubsub })
            .addResource(class extends WebResourceBase<{ pubsub: PubSub<string> }> {
                static path = /sse/;

                async GET() {
                    return this.context.pubsub.subscribe();
                }
            });

        // 1. WebRequest.signal remains armed after dispatchRequest() until webres.close(), which also aborts it
        const emitter = new EventEmitter();
        const req = fakedReq('GET', '/sse');
        Object.assign(req.incomingMessage, { socket: emitter });

        const res = await ws.dispatchRequest(req);
        expect(req.signal.aborted).toBe(false);
        expect(emitter.listenerCount('close')).toBe(1);

        await res.close();
        expect(emitter.listenerCount('close')).toBe(0);
        expect(req.aborted).toBe(true);

        // 2. A disconnect while the response is open is seen by both aborted and signal
        const emitter2 = new EventEmitter();
        const req2 = fakedReq('GET', '/sse');
        Object.assign(req2.incomingMessage, { socket: emitter2 });

        const res2 = await ws.dispatchRequest(req2);
        expect(req2.aborted).toBe(false);
        emitter2.emit('close');
        expect(req2.aborted).toBe(true);
        expect(req2.signal.aborted).toBe(true);
        await res2.close();
    });

    it('closes the discarded EventStreamResponse source and releases the permit when an outer filter throws', async () => {
        expect.assertions(3);
        jest.spyOn(console, 'warn').mockImplementation(() => void 0);

        const sem    = new Semaphore(1);
        const pubsub = new PubSub<string>(10);
        const ws     = new WebService({ sem, pubsub })
            .addFilter(class extends WebFilterBase<{ sem: Semaphore; pubsub: PubSub<string> }> {
                static path = /sse/;

                async filter(next: () => Promise<WebResponse>): Promise<WebResponse> {
                    await next();
                    throw new WebError(WebStatus.FORBIDDEN, 'Denied');
                }
            })
            .addFilter(class extends ConcurrencyLimitFilter<{ sem: Semaphore; pubsub: PubSub<string> }> {
                static path = /sse/;

                protected override getLimiter() {
                    return this.context.sem;
                }
            })
            .addResource(class extends WebResourceBase<{ sem: Semaphore; pubsub: PubSub<string> }> {
                static path = /sse/;

                async GET() {
                    return this.context.pubsub.subscribe();
                }
            });

        const denied = await dispatchRequest(ws, fakedReq('GET', '/sse'));
        expect(denied.status).toBe(WebStatus.FORBIDDEN);
        expect(pubsub.subscribers).toBe(0);
        expect(sem.value).toBe(1);
    });
});

describe('FairConcurrencyLimitFilter', () => {
    it('queues fairly across flows with FairSemaphore', async () => {
        expect.assertions(3);

        const sem   = new FairSemaphore(1);
        const order: string[] = [];
        const ws    = new WebService({ sem })
            .addFilter(class extends FairConcurrencyLimitFilter<{ sem: FairSemaphore }> {
                static path = /fair/;

                protected override getLimiter() {
                    return this.context.sem;
                }

                protected override getFlowId() {
                    return this.args.string('@x-flow');
                }

                protected override getTimeout() {
                    return 5_000;
                }
            })
            .addResource(class {
                static path = /fair/;

                async GET(args: WebArguments) {
                    order.push(args.string('@x-id'));
                    return args.string('@x-id');
                }
            });

        // Hold the single permit with first request
        const first = await dispatchRequest(ws, fakedReq('GET', '/fair', { 'x-flow': 'a', 'x-id': 'a0' }));

        // Enqueue two requests for flow A, then one for flow B
        const pA1 = dispatchRequest(ws, fakedReq('GET', '/fair', { 'x-flow': 'a', 'x-id': 'a1' }));
        const pA2 = dispatchRequest(ws, fakedReq('GET', '/fair', { 'x-flow': 'a', 'x-id': 'a2' }));
        const pB1 = dispatchRequest(ws, fakedReq('GET', '/fair', { 'x-flow': 'b', 'x-id': 'b1' }));

        await new Promise((r) => setImmediate(r));
        await first.close();

        const rA1 = await pA1;
        await rA1.close();
        const rB1 = await pB1;
        await rB1.close();
        const rA2 = await pA2;
        await rA2.close();

        // FairSemaphore interleaves flow A and flow B instead of starving B behind A2
        expect(order).toEqual(['a0', 'a1', 'b1', 'a2']);
        expect(rB1.status).toBe(WebStatus.OK);
        expect(sem.value).toBe(1);
    });

    it('supports KeyedPool<K, FairSemaphore> with separate key and flow ID', async () => {
        expect.assertions(4);
        jest.spyOn(console, 'warn').mockImplementation(() => void 0);

        const pool = new KeyedPool((_tenant: string) => new FairSemaphore(1));
        const ws   = new WebService({ pool })
            .addFilter(class extends FairConcurrencyLimitFilter<{ pool: KeyedPool<string, FairSemaphore> }> {
                static path = /tenant/;

                protected override getLimiter() {
                    return this.context.pool;
                }

                protected override getKey() {
                    return this.args.string('@x-tenant');
                }

                protected override getFlowId() {
                    return this.args.string('@x-user');
                }
            })
            .addResource(class {
                static path = /tenant/;

                async GET() {
                    return 'ok';
                }
            });

        const t1a = await dispatchRequest(ws, fakedReq('GET', '/tenant', { 'x-tenant': 't1', 'x-user': 'u1' }));
        const t1b = await dispatchRequest(ws, fakedReq('GET', '/tenant', { 'x-tenant': 't1', 'x-user': 'u2' }));
        const t2a = await dispatchRequest(ws, fakedReq('GET', '/tenant', { 'x-tenant': 't2', 'x-user': 'u1' }));

        expect(t1a.status).toBe(WebStatus.OK);
        expect(t1b.status).toBe(WebStatus.TOO_MANY_REQUESTS);
        expect(t2a.status).toBe(WebStatus.OK);

        await t1a.close();
        await t2a.close();
        await new Promise((r) => setImmediate(r));
        expect(pool.size).toBe(0);
    });

    it('uses remoteAddress as default flow ID and supports non-string flow IDs', async () => {
        expect.assertions(4);

        const defaultSem = new FairSemaphore(1);
        const defaultWs = new WebService({ sem: defaultSem })
            .addFilter(class extends FairConcurrencyLimitFilter<{ sem: FairSemaphore }> {
                static path = /def/;

                protected override getLimiter() {
                    return this.context.sem;
                }

                protected override getTimeout() {
                    return 5_000;
                }
            })
            .addResource(class {
                static path = /def/;

                async GET() {
                    return 'ok';
                }
            });

        const first = await dispatchRequest(defaultWs, fakedReq('GET', '/def'));
        const secondPromise = dispatchRequest(defaultWs, fakedReq('GET', '/def'));
        setTimeout(() => void first.close(), 10);
        const second = await secondPromise;
        expect(second.status).toBe(WebStatus.OK);
        await second.close();

        // Non-string flow ID (FairSemaphore<number>)
        const numSem = new FairSemaphore<number>(1);
        const numWs = new WebService({ sem: numSem })
            .addFilter(class extends FairConcurrencyLimitFilter<{ sem: FairSemaphore<number> }, number> {
                static path = /num/;

                protected override getLimiter() {
                    return this.context.sem;
                }

                protected override getFlowId() {
                    return this.args.number('@x-flow');
                }

                protected override getTimeout() {
                    return 5_000;
                }
            })
            .addResource(class {
                static path = /num/;

                async GET() {
                    return 'ok';
                }
            });

        const n1 = await dispatchRequest(numWs, fakedReq('GET', '/num', { 'x-flow': '1' }));
        const n2Promise = dispatchRequest(numWs, fakedReq('GET', '/num', { 'x-flow': '2' }));
        setTimeout(() => void n1.close(), 10);
        const n2 = await n2Promise;
        expect(n1.status).toBe(WebStatus.OK);
        expect(n2.status).toBe(WebStatus.OK);
        await n2.close();
        expect(numSem.value).toBe(1);
    });
});
