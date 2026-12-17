import { sleep } from '@divine/commons';
import { expect } from '@std/expect';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FileURI, FileWatchEvent } from '../../src/index.ts';

describe('file URIs', () => {
    it('watches for file changes', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'wsf-file-test-'));

        try {
            const uri    = FileURI.create(dir);
            const file   = join(dir, 'hello.txt');
            const events: FileWatchEvent['type'][] = [];

            const watching = (async () => {
                for await (const event of uri.watch()) {
                    if (event.uri.pathname === file) {
                        events.push(event.type);

                        if (events.length === 3) {
                            break;
                        }
                    }
                }
            })();

            await sleep(200);
            writeFileSync(file, 'v1');
            await sleep(200);
            writeFileSync(file, 'v2');
            await sleep(200);
            unlinkSync(file);

            await Promise.race([
                watching,
                new Promise<never>((_, reject) => {
                    setTimeout(() => reject(new Error(`Timed out waiting for watch events (got: ${events.join(', ')})`)), 5000).unref();
                }),
            ]);

            expect(events).toStrictEqual(['create', 'update', 'delete']);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
