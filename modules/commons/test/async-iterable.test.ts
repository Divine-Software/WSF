import { unblocked } from '../src';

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

describe('unblocked', () => {
    it('yields undefined while the source is waiting, then the next value', async () => {
        expect.assertions(2);

        let wake!: () => void;
        const ready = new Promise<void>((resolve) => { wake = resolve; });

        async function* source() {
            await ready;
            yield 'one';
        }

        const it = unblocked(source(), 10);

        expect(await it.next()).toEqual({ done: false, value: undefined });
        wake();
        expect(await it.next()).toEqual({ done: false, value: 'one' });
    });

    it('returns at once while the source is waiting, and closes the source when it wakes up', async () => {
        expect.assertions(4);

        let wake!: () => void;
        let closed = false;
        const ready = new Promise<void>((resolve) => { wake = resolve; });

        async function* source() {
            try {
                await ready;
                yield 'never seen';
            } finally {
                closed = true;
            }
        }

        const it = unblocked(source(), 10);

        expect(await it.next()).toEqual({ done: false, value: undefined }); // Source is now stuck in its next()
        expect(await settles(it.return(undefined))).toBe(true);
        expect(closed).toBe(false);

        wake();
        await new Promise((resolve) => setImmediate(resolve));
        expect(closed).toBe(true);
    });

    it('lets for await exit while the source is waiting', async () => {
        expect.assertions(1);

        async function* source() {
            await new Promise(() => undefined); // Never wakes up
            yield 'never seen';
        }

        const loop = (async () => {
            for await (const value of unblocked(source(), 10)) {
                if (value === undefined) {
                    break; // A keep-alive tick, like EventStreamResponse stopping on server shutdown
                }
            }
        })();

        expect(await settles(loop)).toBe(true);
    });

    it('returns normally when no next() is pending', async () => {
        expect.assertions(2);

        let closed = false;

        async function* source() {
            try {
                yield 'one';
                yield 'two';
            } finally {
                closed = true;
            }
        }

        const it = unblocked(source(), 1_000);

        expect(await it.next()).toEqual({ done: false, value: 'one' });
        await it.return(undefined);
        expect(closed).toBe(true);
    });
});
