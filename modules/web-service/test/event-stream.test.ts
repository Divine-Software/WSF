import { PubSub } from '@divine/synchronization';
import { EventStreamResponse } from '../src';
import { fakedReq } from './test-utils';

async function settles(promise: Promise<unknown>, timeout = 1_000) {
    let timer: NodeJS.Timeout | undefined;

    try {
        return await Promise.race([
            promise.then(() => true),
            new Promise<boolean>((resolve) => { timer = setTimeout(resolve, timeout, false); }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

const nextTick = () => new Promise((resolve) => setImmediate(resolve));
const eventsOf = (res: EventStreamResponse<unknown>) => res.body as AsyncGenerator<unknown>;

describe('EventStreamResponse', () => {
    it('does not hang close() while the source is waiting for its next event', async () => {
        expect.assertions(5);

        const pubsub = new PubSub<string>(10);
        const res    = new EventStreamResponse(pubsub.subscribe());
        const first  = eventsOf(res).next(); // Starts the stream, which then waits for an event

        await nextTick();
        expect(pubsub.subscribers).toBe(1);
        expect(await settles(res.close())).toBe(true);

        // The source can't be interrupted while it's waiting, but it is closed as soon as it wakes up
        pubsub.publish('late');
        expect(await settles(first)).toBe(true);
        await nextTick();
        expect(pubsub.subscribers).toBe(0);
        expect(await settles(res.close())).toBe(true);
    });

    it('wakes a source bound to the request signal when the response is closed', async () => {
        expect.assertions(4);

        const error  = jest.spyOn(console, 'error').mockImplementation(() => void 0);
        const pubsub = new PubSub<string>(10);
        const req    = fakedReq('GET', '/sse');
        const res    = new EventStreamResponse(pubsub.subscribe({ signal: req.signal }), undefined, undefined, null, {
            get aborted() { return req.aborted; },
        });

        res.addFinalizer(() => req.close()); // Just like WebService.dispatchRequest() does

        const first = eventsOf(res).next(); // Starts the stream, which then waits for an event

        await nextTick();
        expect(pubsub.subscribers).toBe(1);
        await res.close();

        // No event is ever published: the abort is what wakes the source up so it can end
        expect(await settles(first)).toBe(true);
        await nextTick();
        expect(pubsub.subscribers).toBe(0);
        expect(error).not.toHaveBeenCalled();
        error.mockRestore();
    });

    it('closes a source that was never started', async () => {
        expect.assertions(2);

        const pubsub = new PubSub<string>(10);
        const res    = new EventStreamResponse(pubsub.subscribe());

        expect(pubsub.subscribers).toBe(1);
        await res.close();
        expect(pubsub.subscribers).toBe(0);
    });

    it('ends quietly when the source fails because the client went away', async () => {
        expect.assertions(2);

        const error  = jest.spyOn(console, 'error').mockImplementation(() => void 0);
        const signal = { aborted: false };
        const events = [];

        async function* source() {
            yield 'one';
            signal.aborted = true;
            throw new DOMException('Request aborted', 'AbortError');
        }

        for await (const event of eventsOf(new EventStreamResponse(source(), undefined, undefined, null, signal))) {
            events.push(event);
        }

        expect(events).toHaveLength(1);
        expect(error).not.toHaveBeenCalled();
        error.mockRestore();
    });

    it('still reports source failures to clients that are still there', async () => {
        expect.assertions(3);

        const error  = jest.spyOn(console, 'error').mockImplementation(() => void 0);
        const events = [];

        async function* source() {
            yield 'one';
            throw new Error('boom');
        }

        for await (const event of eventsOf(new EventStreamResponse(source(), undefined, undefined, null, { aborted: false }))) {
            events.push(event);
        }

        expect(events).toHaveLength(2);
        expect(events[1]).toMatchObject({ event: 'error' });
        expect(error).toHaveBeenCalledTimes(1);
        error.mockRestore();
    });
});
