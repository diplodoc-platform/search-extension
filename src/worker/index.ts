/// <reference no-default-lib="true"/>
/// <reference lib="ES2019" />
/// <reference lib="webworker" />

/* eslint-disable new-cap */
import type {Registry, WorkerConfig} from '../types';
import type {ISearchWorkerApi} from '@diplodoc/client';
import type {Builder} from 'lunr';
import type {SearchResult} from './search';

import lunr, {Index} from 'lunr';

import {search} from './search';
import {format, long, paginateResult, short} from './format';
import {countResultsByTag, createRegistryResults, filterResultsByTags} from './tags';

export {WorkerConfig};

// Default type of `self` is `WorkerGlobalScope & typeof globalThis`
// https://github.com/microsoft/TypeScript/issues/14877
declare const self: ServiceWorkerGlobalScope & {
    config?: WorkerConfig;
    api?: ISearchWorkerApi;
    language?: (lunr: unknown) => Builder.Plugin;
    index: object;
    registry: Registry;
};

const NOT_INITIALIZED = {
    message: 'Worker is not initialized with required config!',
    code: 'NOT_INITIALIZED',
};

const MAX_COUNT_RESULT = 100;

export function AssertConfig(config: unknown): asserts config is WorkerConfig {
    if (!config) {
        throw NOT_INITIALIZED;
    }
}

let config: WorkerConfig | null = null;
let index: Index | null = null;
let registry: Registry | null = null;

let lastQuery: string | null = null;
let lastGroup: string | undefined;
let lastResult: SearchResult[] | null = null;

self.api = {
    async init() {
        config = {
            tolerance: 2,
            confidence: 'phrased',
            ...self.config,
        } as WorkerConfig;
    },

    async suggest(query, count, group?: string) {
        AssertConfig(config);

        const [index, registry] = await load();
        const results = search(config, index, query, count, false, groupFilter(registry, group));

        return format(
            config,
            results,
            registry,
            short,
            group ? undefined : config.resources.groups,
        );
    },

    async search(query, count, page, tags = [], group?: string) {
        AssertConfig(config);

        const [index, registry] = await load();

        const accept = groupFilter(registry, group);
        let result: SearchResult[];

        if (!query.trim()) {
            result = createRegistryResults(registry);
            if (accept) {
                result = result.filter(({ref}) => accept(ref));
            }
        } else if (lastQuery === query && lastGroup === group && lastResult) {
            result = lastResult;
        } else {
            result = search(config, index, query, MAX_COUNT_RESULT, true, accept);

            lastQuery = query;
            lastGroup = group;
            lastResult = result;
        }

        const filteredResult = filterResultsByTags(result, registry, tags);
        const {items, total} = paginateResult(filteredResult, count, page);

        return {
            items: format(
                config,
                items,
                registry,
                long,
                group ? undefined : config.resources.groups,
                Boolean(config.resources.groups?.length),
            ),
            total,
            tagCounts:
                !query.trim() || result.length < MAX_COUNT_RESULT
                    ? countResultsByTag(result, registry)
                    : undefined,
        };
    },
} as ISearchWorkerApi;

// Apply the scope inside each strategy, before the result budget is exhausted.
function groupFilter(registry: Registry, group?: string) {
    return group ? (ref: string) => registry[ref]?.searchGroup === group : undefined;
}

async function load(): Promise<[Index, Registry]> {
    AssertConfig(config);

    if (index && registry) {
        return [index, registry];
    }

    const promise: Promise<[Index, Registry]> = (async () => {
        const scripts = [
            `${config.base}/${config.resources.index}`,
            `${config.base}/${config.resources.registry}`,
            config.resources.language && `${config.base}/${config.resources.language}`,
        ].filter(Boolean) as string[];

        // Load resources using importScripts instead of fetch
        // because fetch will produce CORS errors on file:// protocol
        importScripts(...scripts);

        const {index, registry, language} = self;

        if (language) {
            language(lunr);
        }

        return [Index.load(index), registry];
    })();

    promise.catch((error) => {
        // eslint-disable-next-line no-console
        console.error(error);
    });

    [index, registry] = await promise;

    return [index, registry];
}
