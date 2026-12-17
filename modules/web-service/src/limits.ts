/* eslint-disable @typescript-eslint/no-unused-vars */

import { WebError, WebStatus } from './error.ts';
import { WebArguments, WebFilterBase, WebResource } from './resource.ts';
import { WebResponse, WebResponseHeaders, WebResponses } from './response.ts';

/** Structural handle interface matching `RateLimiter.limit()` from `@divine/synchronization`. */
export interface RateLimitHandle {
    /** Estimated milliseconds until a charge can be taken, or `Infinity` if unavailable/closed. */
    readonly waitingTime: number;

    /** Number of additional charges at this handle's cost that can be taken immediately. */
    readonly remaining: number;

    /**
     * Attempts an immediate charge without waiting.
     *
     * @returns A refund function if charged, or `undefined` if quota is unavailable.
     */
    take(): (() => void) | undefined;

    /**
     * Attempts to charge immediately, then waits and retries if quota is unavailable.
     *
     * @param options  Milliseconds to wait, or options with an optional timeout and abort signal.
     * @returns        A refund function if charged, or `undefined` if the wait timed out.
     */
    wait(options?: number | { timeout?: number; signal?: AbortSignal }): Promise<(() => void) | undefined>;

    /** Clears tracked debt for this handle's key. */
    reset(): void;
}

/**
 * Structural rate-limiter interface matching `RateLimiter` from `@divine/synchronization`.
 *
 * @template K The key type used to track quota. Defaults to `string`.
 */
export interface RateLimiterLike<K = string> {
    /**
     * Creates a handle bound to the given key and optional cost.
     *
     * @param key   The key whose quota the handle uses.
     * @param cost  Units consumed by each successful charge.
     * @returns     A {@link RateLimitHandle} bound to the key and cost.
     */
    limit(key: K, cost?: number): RateLimitHandle;
}

/**
 * A rate-limiting {@link WebFilter} helper class compatible with `RateLimiter` from `@divine/synchronization` (or any
 * {@link RateLimiterLike} implementation).
 *
 * Because {@link WebService} constructs a fresh filter instance per incoming request, the limiter instance itself must
 * be owned outside the filter (for example on the service {@link WebFilterBase.context | context}) and returned from
 * {@link getLimiter}.
 *
 * By default, each request charges 1 unit against {@link WebRequest.remoteAddress} without waiting, and rejects
 * requests that exceed the limit with `429 Too Many Requests` and a `Retry-After` header. Override {@link getKey},
 * {@link getCost}, {@link getTimeout}, {@link shouldRefund}, or {@link toWebResponse} to customize the behavior.
 *
 * @template Context The type of the WebService context.
 * @template K       The key type used by the limiter. Defaults to `string`.
 */
export abstract class RateLimitFilter<Context, K = string> extends WebFilterBase<Context> {
    async filter(next: () => Promise<WebResponse>, args: WebArguments, resource: () => Promise<WebResource>): Promise<WebResponses> {
        const limit = await this.getLimit(resource);

        if (!limit) {
            return await next();
        }

        const timeout = await this.getTimeout(resource);
        const refund  = timeout > 0
            ? await limit.wait({ timeout, signal: args.request.signal })
            : limit.take();

        if (!refund) {
            return await this.toWebResponse(undefined, limit, resource);
        }

        const response = await next();

        if (await this.shouldRefund(response, resource)) {
            refund();
        }

        return await this.toWebResponse(response, limit, resource);
    }

    /**
     * Returns the {@link RateLimiterLike} to use for this request, or `undefined` to bypass rate limiting.
     *
     * @param resource  A function that returns the resource that this request matched.
     * @returns         The limiter to charge, or `undefined` to skip rate limiting.
     */
    protected abstract getLimiter(resource: () => Promise<WebResource>): RateLimiterLike<K> | undefined | Promise<RateLimiterLike<K> | undefined>;

    /**
     * Returns the rate-limit key for this request, or `undefined` to bypass rate limiting.
     *
     * Defaults to {@link WebRequest.remoteAddress}.
     *
     * @param resource  A function that returns the resource that this request matched.
     * @returns         The key to charge, or `undefined` to skip rate limiting.
     */
    protected getKey(resource: () => Promise<WebResource>): K | undefined | Promise<K | undefined> {
        return this.args.request.remoteAddress as K;
    }

    /**
     * Returns the number of quota units to charge for this request. Defaults to `1`.
     *
     * @param resource  A function that returns the resource that this request matched.
     * @returns         A positive safe integer cost.
     */
    protected getCost(resource: () => Promise<WebResource>): number | Promise<number> {
        return 1;
    }

    /**
     * Returns the maximum time in milliseconds to wait for quota before rejecting the request.
     *
     * Defaults to `0` (try an immediate charge without waiting).
     *
     * @param resource  A function that returns the resource that this request matched.
     * @returns         Wait timeout in milliseconds, or `0` to fail immediately.
     */
    protected getTimeout(resource: () => Promise<WebResource>): number | Promise<number> {
        return 0;
    }

    /**
     * Resolves the {@link RateLimitHandle} for this request by combining {@link getLimiter}, {@link getKey}, and
     * {@link getCost}.
     *
     * Subclasses normally do not need to override this method — implement {@link getLimiter} (and optionally
     * {@link getKey} and {@link getCost}) instead. Only override `getLimit` for advanced cases such as supplying a
     * pre-built handle or bypassing those hooks altogether.
     *
     * @param resource  A function that returns the resource that this request matched.
     * @returns         The {@link RateLimitHandle} to charge, or `undefined` to skip rate limiting.
     */
    protected async getLimit(resource: () => Promise<WebResource>): Promise<RateLimitHandle | undefined> {
        const limiter = await this.getLimiter(resource);
        const key     = limiter ? await this.getKey(resource) : undefined;

        return limiter && key !== undefined ? limiter.limit(key, await this.getCost(resource)) : undefined;
    }

    /**
     * Determines whether the quota charged for this request should be refunded after the downstream handler completes.
     *
     * Defaults to `false`. Override to refund quota conditionally, for example when a login request succeeds.
     *
     * @param response  The response produced by the downstream filter or resource.
     * @param resource  A function that returns the resource that this request matched.
     * @returns         `true` to refund the charge, or `false` to keep it consumed.
     */
    protected shouldRefund(response: WebResponse, resource: () => Promise<WebResource>): boolean | Promise<boolean> {
        return false;
    }

    /**
     * Converts the rate-limit outcome into a {@link WebResponse}.
     *
     * When `response` is defined, the request was allowed and `response` is returned as-is by default; override to
     * attach rate-limit headers or otherwise modify the response. When `response` is `undefined`, the request was
     * rate-limited and a `429 Too Many Requests` {@link WebError} (with a `Retry-After` header when finite) is thrown
     * by default.
     *
     * @param response  The downstream {@link WebResponse} if the request was allowed, or `undefined` if rate-limited.
     * @param limit     The {@link RateLimitHandle} that was checked for this request.
     * @param resource  A function that returns the resource that this request matched.
     * @returns         The response to send to the client.
     */
    protected toWebResponse(response: WebResponse | undefined, limit: RateLimitHandle, resource: () => Promise<WebResource>): WebResponses | Promise<WebResponses> {
        if (response) {
            return response;
        } else {
            const waitingTime = limit.waitingTime;
            const headers: WebResponseHeaders = Number.isFinite(waitingTime)
                ? { 'retry-after': Math.max(1, Math.ceil(waitingTime / 1_000)) }
                : {};

            throw new WebError(WebStatus.TOO_MANY_REQUESTS, 'Too many requests.', headers);
        }
    }
}

/** Structural semaphore interface matching `Semaphore` from `@divine/synchronization`. */
export interface SemaphoreLike {
    /** The current permit balance: positive for available permits, negative for pending waiters. */
    readonly value: number;

    /**
     * Tries to take a permit immediately without waiting.
     *
     * @returns `true` if a permit was taken, or `false` otherwise.
     */
    take(): boolean;

    /**
     * Takes a permit, waiting if necessary.
     *
     * @param options  Milliseconds to wait, or options with an optional timeout and abort signal.
     * @returns        `true` if a permit was taken, or `false` on timeout.
     */
    wait(options?: number | { timeout?: number; signal?: AbortSignal }): Promise<boolean>;

    /** Returns one permit, waking a pending waiter if one exists. */
    signal(): void;
}

/**
 * Structural fair-semaphore interface matching `FairSemaphore` from `@divine/synchronization`.
 *
 * @template F The flow ID type used for fair queueing. Defaults to `string`.
 */
export interface FairSemaphoreLike<F = string> {
    /** The current permit balance: positive for available permits, negative for pending waiters. */
    readonly value: number;

    /**
     * Tries to take a permit immediately without joining a flow.
     *
     * @returns `true` if a permit was taken, or `false` otherwise.
     */
    take(): boolean;

    /**
     * Takes a permit, waiting fairly across flows if necessary.
     *
     * @param id       The flow ID used when the request must wait.
     * @param options  Milliseconds to wait, or options with an optional timeout and abort signal.
     * @returns        `true` if a permit was taken, or `false` on timeout.
     */
    wait(id: F, options?: number | { timeout?: number; signal?: AbortSignal }): Promise<boolean>;

    /** Returns one permit, waking a pending waiter if one exists. */
    signal(): void;
}

/**
 * Structural keyed-pool interface matching `KeyedPool` from `@divine/synchronization`.
 *
 * @template K The key type used to look up or create values.
 * @template V The value type shared among overlapping callbacks for a key.
 */
export interface KeyedPoolLike<K, V> {
    /**
     * Runs a callback with the value for a key, creating the value on demand and releasing it when the last callback
     * settles.
     *
     * @template T        The resolved type of the callback's result.
     * @param    key      The key used to look up or create the value.
     * @param    callback Uses the value until the returned promise settles.
     * @returns           The callback's result.
     */
    with<T>(key: K, callback: (value: V) => T | PromiseLike<T>): Promise<T>;
}

function isKeyedPool<K, V>(limiter: V | KeyedPoolLike<K, V>): limiter is KeyedPoolLike<K, V> {
    return typeof limiter === 'object' && limiter !== null && 'with' in limiter;
}

abstract class ConcurrencyLimitFilterBase<Context, K, S extends { readonly value: number; signal(): void }> extends WebFilterBase<Context> {
    async filter(next: () => Promise<WebResponse>, args: WebArguments, resource: () => Promise<WebResource>): Promise<WebResponses> {
        const limiter = await this.getLimiter(resource);

        if (!limiter) {
            return await next();
        }

        const holdPermit = async (sem: S, resolve: (result: WebResponses) => void): Promise<void> => {
            if (!await this._acquire(sem, await this.getTimeout(resource), args.request.signal, resource)) {
                resolve(await this.toWebResponse(undefined, sem.value, resource));
                return;
            }

            try {
                const result = await this.toWebResponse(await next(), sem.value, resource);

                if (result instanceof WebResponse) {
                    // Return the WebResponse now (via resolve), but hold the permit (and KeyedPool entry) until close()
                    await new Promise<void>((onClose) => {
                        result.addFinalizer(onClose);
                        resolve(result);
                    });
                } else {
                    resolve(result);
                }
            } finally {
                sem.signal();
            }
        };

        if (isKeyedPool(limiter)) {
            const key = await this.getKey(resource);

            if (key === undefined) {
                return await next();
            } else {
                return await new Promise<WebResponses>((resolve, reject) => {
                    void limiter.with(key, (sem) => holdPermit(sem, resolve)).catch(reject);
                });
            }
        } else {
            return await new Promise<WebResponses>((resolve, reject) => {
                void holdPermit(limiter, resolve).catch(reject);
            });
        }
    }

    protected abstract _acquire(sem: S, timeout: number, signal: AbortSignal, resource: () => Promise<WebResource>): Promise<boolean>;

    /**
     * Returns the semaphore or {@link KeyedPoolLike} to use for this request, or `undefined` to bypass concurrency
     * limiting.
     *
     * @param resource  A function that returns the resource that this request matched.
     * @returns         The semaphore or keyed pool to acquire from, or `undefined` to skip concurrency limiting.
     */
    protected abstract getLimiter(resource: () => Promise<WebResource>): S | KeyedPoolLike<K, S> | undefined | Promise<S | KeyedPoolLike<K, S> | undefined>;

    /**
     * Returns the pool key for this request when {@link getLimiter} returns a {@link KeyedPoolLike}, or `undefined` to
     * bypass concurrency limiting. Not called when {@link getLimiter} returns a semaphore directly.
     *
     * Defaults to {@link WebRequest.remoteAddress}.
     *
     * @param resource  A function that returns the resource that this request matched.
     * @returns         The key to look up in the pool, or `undefined` to skip concurrency limiting.
     */
    protected getKey(resource: () => Promise<WebResource>): K | undefined | Promise<K | undefined> {
        return this.args.request.remoteAddress as K;
    }

    /**
     * Returns the maximum time in milliseconds to wait for a permit before rejecting the request.
     *
     * Defaults to `0` (try an immediate acquisition without waiting).
     *
     * @param resource  A function that returns the resource that this request matched.
     * @returns         Wait timeout in milliseconds, or `0` to fail immediately.
     */
    protected getTimeout(resource: () => Promise<WebResource>): number | Promise<number> {
        return 0;
    }

    /**
     * Converts the concurrency-limit outcome into a {@link WebResponse}.
     *
     * When `response` is defined, the request was allowed and `response` is returned as-is by default. When `response`
     * is `undefined`, no permit could be acquired and a `429 Too Many Requests` {@link WebError} is thrown by default.
     *
     * @param response  The downstream {@link WebResponse} if the request was allowed, or `undefined` if rejected.
     * @param value     The semaphore's current permit balance (positive for available permits, negative for pending
     *                  waiters).
     * @param resource  A function that returns the resource that this request matched.
     * @returns         The response to send to the client.
     */
    protected toWebResponse(response: WebResponse | undefined, value: number, resource: () => Promise<WebResource>): WebResponses | Promise<WebResponses> {
        if (response) {
            return response;
        } else {
            throw new WebError(WebStatus.TOO_MANY_REQUESTS, 'Too many concurrent requests.');
        }
    }
}

/**
 * A concurrency-limiting {@link WebFilter} helper class compatible with `Semaphore` and `KeyedPool<K, Semaphore>` from
 * `@divine/synchronization` (or any {@link SemaphoreLike} / {@link KeyedPoolLike} implementation).
 *
 * Permits are held until {@link WebResponse.close} is called (which {@link WebService.requestEventHandler} invokes
 * after streaming the response body finishes), so streaming responses such as SSE and file downloads remain counted
 * for their full lifetime. Callers invoking {@link WebService.dispatchRequest} directly must call
 * {@link WebResponse.close} to release the permit.
 *
 * Because {@link WebService} constructs a fresh filter instance per incoming request, the semaphore or keyed pool
 * itself must be owned outside the filter (for example on the service {@link WebFilterBase.context | context}) and
 * returned from {@link getLimiter}.
 *
 * @template Context The type of the WebService context.
 * @template K       The key type used when {@link getLimiter} returns a {@link KeyedPoolLike}. Defaults to `string`.
 */
export abstract class ConcurrencyLimitFilter<Context, K = string> extends ConcurrencyLimitFilterBase<Context, K, SemaphoreLike> {
    protected async _acquire(sem: SemaphoreLike, timeout: number, signal: AbortSignal): Promise<boolean> {
        return timeout > 0 ? await sem.wait({ timeout, signal }) : sem.take();
    }
}

/**
 * A fair concurrency-limiting {@link WebFilter} helper class compatible with `FairSemaphore` and
 * `KeyedPool<K, FairSemaphore>` from `@divine/synchronization` (or any {@link FairSemaphoreLike} /
 * {@link KeyedPoolLike} implementation).
 *
 * Like {@link ConcurrencyLimitFilter}, permits are held until {@link WebResponse.close} is called, covering the full
 * streaming phase of the response. When requests must wait for a permit ({@link getTimeout} > 0), they are queued
 * fairly across flows identified by {@link getFlowId}.
 *
 * @template Context The type of the WebService context.
 * @template F       The flow ID type used for fair queueing. Defaults to `string`.
 * @template K       The key type used when {@link getLimiter} returns a {@link KeyedPoolLike}. Defaults to `string`.
 */
export abstract class FairConcurrencyLimitFilter<Context, F = string, K = string> extends ConcurrencyLimitFilterBase<Context, K, FairSemaphoreLike<F>> {
    protected async _acquire(sem: FairSemaphoreLike<F>, timeout: number, signal: AbortSignal, resource: () => Promise<WebResource>): Promise<boolean> {
        return timeout > 0 ? await sem.wait(await this.getFlowId(resource), { timeout, signal }) : sem.take();
    }

    /**
     * Returns the flow ID used for fair queueing when waiting for a permit.
     *
     * Defaults to {@link WebRequest.remoteAddress}.
     *
     * @param resource  A function that returns the resource that this request matched.
     * @returns         The flow ID passed to {@link FairSemaphoreLike.wait}.
     */
    protected getFlowId(resource: () => Promise<WebResource>): F | Promise<F> {
        return this.args.request.remoteAddress as F;
    }
}
