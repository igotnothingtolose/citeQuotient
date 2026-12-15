import type { Engine } from '@cq/core';
import { DATAFORSEO_ADAPTERS, type EngineAdapter } from './dataforseo/adapters';
import type { Provider } from './types';

/**
 * Every adapter, by provider and engine. The pipeline looks up the adapter named on each task, so
 * a second provider for an engine is one more entry here and nothing else (SP-17).
 */
const ADAPTERS: Readonly<Record<Provider, Readonly<Record<Engine, EngineAdapter>>>> = {
  dataforseo: DATAFORSEO_ADAPTERS,
};

export function adapterFor(provider: Provider, engine: Engine): EngineAdapter {
  return ADAPTERS[provider][engine];
}
