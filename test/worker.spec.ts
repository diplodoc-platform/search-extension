import type {Index} from 'lunr';
import type {ISearchWorkerApi} from '@diplodoc/client';
import type {Registry, WorkerConfig} from '../src/types';

import {afterEach, describe, expect, it, vi} from 'vitest';

import {Indexer, ReleaseFormat} from '../src/indexer';

type WorkerScope = {
    config: WorkerConfig;
    index: object;
    registry: Registry;
    api?: ISearchWorkerApi & {
        suggest(
            query: string,
            count: number,
            group: string,
        ): ReturnType<ISearchWorkerApi['suggest']>;
        search(
            query: string,
            count: number,
            page: number,
            tags: string[],
            group: string,
        ): ReturnType<ISearchWorkerApi['search']>;
    };
};

describe('worker search tag counts', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.resetModules();
    });

    it('scopes strategies before the limit, isolates the cache and counts tags in the selected group', async () => {
        const indexer = new Indexer();
        for (let i = 0; i < 105; i++) {
            indexer.add('en', `page${i}.html`, {
                title: 'Guide',
                html: 'Guide',
                searchGroup: 'a',
                meta: {tags: ['first']},
            });
        }
        indexer.add('en', 'b.html', {
            title: 'Details',
            html: 'Guide',
            searchGroup: 'b',
            meta: {tags: ['second', '_internal']},
        });
        indexer.add('en', 'other.html', {html: 'Other'});
        indexer.add('en', 'private.html', {
            html: 'Guide',
            searchGroup: 'hidden',
            meta: {noIndex: true},
        });
        expect([...indexer.getGroupIds('en')]).toEqual(['a', 'b']);

        const {index, registry} = indexer.release('en', ReleaseFormat.RAW);
        const scope: WorkerScope = {
            config: {
                base: '/',
                mark: 'mark',
                tolerance: 2,
                confidence: 'phrased',
                resources: {
                    index: 'index.js',
                    registry: 'registry.js',
                    groups: [
                        {value: 'a', title: 'First'},
                        {value: 'b', title: 'Second'},
                    ],
                },
            },
            index: (index as Index).toJSON(),
            registry: registry as Registry,
        };
        vi.stubGlobal('self', scope);
        vi.stubGlobal('importScripts', vi.fn());
        await import('../src/worker/index');
        const api = scope.api;
        if (!api) {
            throw new Error('Expected the search worker to initialize');
        }
        await api.init?.();
        expect((await api.search('guide', 10, 1)).items[0]).toMatchObject({source: 'First'});
        const scoped = await api.search('guide', 10, 1, [], 'b');
        expect(scoped).toMatchObject({
            total: 1,
            tagCounts: {second: 1},
            items: [{link: '/b.html', tags: ['second']}],
        });
        expect(scoped.items[0]).not.toHaveProperty('source');
        expect((await api.search('guide', 10, 1, ['first'], 'b')).total).toBe(0);
        expect((await api.search('guide', 10, 1, [], 'a')).total).toBe(100);
        expect((await api.search('', 10, 1, [], 'b')).total).toBe(1);
        expect((await api.search('', 10, 1)).total).toBe(107);
        expect(await api.suggest('gui', 1, 'b')).toMatchObject([{link: '/b.html'}]);
    });

    it('returns counts before applying tag filters and pagination', async () => {
        const indexer = new Indexer();

        indexer.add('en', 'info.html', {
            title: 'Info',
            html: 'Search content',
            meta: {tags: ['info']},
        });
        indexer.add('en', 'guide.html', {
            title: 'Guide',
            html: 'Search content',
            meta: {tags: ['guide']},
        });

        const {index, registry} = indexer.release('en', ReleaseFormat.RAW);

        if (typeof index === 'string' || typeof registry === 'string') {
            throw new Error('Expected raw search resources');
        }

        const workerScope: WorkerScope = {
            config: {
                base: '/',
                mark: 'mark',
                tolerance: 2,
                confidence: 'phrased',
                resources: {index: 'index.js', registry: 'registry.js'},
            },
            index: (index as Index).toJSON(),
            registry: registry as Registry,
        };

        vi.stubGlobal('self', workerScope);
        vi.stubGlobal('importScripts', vi.fn());

        await import('../src/worker/index');
        await workerScope.api?.init?.();

        const result = await workerScope.api?.search('', 1, 1, ['info']);

        expect(result).toMatchObject({
            total: 1,
            tagCounts: {info: 1, guide: 1},
        });
        expect(result?.items).toHaveLength(1);
    });
});
