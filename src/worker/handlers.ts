import { compareBytes } from '../core/diff/bytes.ts';
import type { Handlers } from './dispatcher.ts';
import type { DeltasticRequests } from './protocol.ts';

export const handlers: Handlers<DeltasticRequests> = {
  compare: {
    priority: 'work',
    run: ({ a, b }, ctx) => compareBytes(a, b, ctx),
  },
};
