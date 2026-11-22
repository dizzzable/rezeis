import 'reflect-metadata';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { describeError, LoggingWsExceptionFilter } from '../src/modules/realtime/logging-ws-exception.filter';
import { RealtimeGateway } from '../src/modules/realtime/realtime.gateway';

describe('the realtime gateway', () => {
  it('is outside the HTTP throttler, whose guard has no HTTP response to answer a frame with', () => {
    const keys = Reflect.getMetadataKeys(RealtimeGateway).map(String);
    assert.ok(keys.some((key) => key.startsWith('THROTTLER:SKIP')), keys.join(', '));
  });

  it('logs what a handler threw by name, message and stack, with the event and the socket', () => {
    const lines: string[] = [];
    const filter = new LoggingWsExceptionFilter();
    (filter as unknown as { logger: { error: (line: string) => void } }).logger = {
      error: (line) => lines.push(line),
    };

    filter.catch(new TypeError('res.header is not a function'), {
      switchToWs: () => ({ getPattern: () => 'subscribe', getClient: () => ({ id: 'socket-1' }) }),
    } as never);

    assert.match(lines[0] ?? '', /event=subscribe, socket=socket-1\): TypeError: res\.header is not a function/);
  });

  it('still names an error that is not an Error, where the default handler wrote {}', () => {
    assert.equal(describeError({ code: 'P1001' }), '{"code":"P1001"}');
    assert.equal(describeError(undefined), 'undefined');
  });
});
