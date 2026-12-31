import { describeError } from './describe-error.js';

describe('describeError', () => {
  it('includes the code when the message is empty', () => {
    expect(describeError(Object.assign(new AggregateError([]), { code: 'ECONNREFUSED' }))).toBe('ECONNREFUSED');
  });

  it('flattens messages and accepts non-errors', () => {
    expect(describeError(new Error('\nfirst\n\nsecond'))).toBe('first second');
    expect(describeError('plain')).toBe('plain');
  });
});
