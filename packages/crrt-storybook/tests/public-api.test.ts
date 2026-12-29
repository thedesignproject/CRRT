import { expect, expectTypeOf, it } from 'vitest';
import * as api from '../src/index';

// `npm run typecheck` fails if the callback type changes: listeners written for 0.2.1 must keep compiling.
it('keeps the public session subscription and hides the panel\'s own one', () => {
  expectTypeOf(api.subscribeScopedSessions).toEqualTypeOf<(listener: () => void) => () => void>();
  expect(api).not.toHaveProperty('subscribeSessionKeys');
});
