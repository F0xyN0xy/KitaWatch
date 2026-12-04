import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attachBotGatewayMetrics,
  sanitizePublicStatusPayload,
} from '../public-status.mjs';

test('attaches gateway metrics by monitor ID without relying on public descriptions', () => {
  const payload = {
    services: [
      { id: '101', name: 'Rekoda', description: 'Availability and response-time monitoring.' },
      { id: '202', name: 'KitaWatch Bot', description: 'Availability and response-time monitoring.' },
    ],
    current: {
      '101': { status: 'operational', latencyMs: 84 },
    },
  };

  const result = attachBotGatewayMetrics(payload, [
    { key: 'rekoda', gatewayLatencyMs: 42, gatewayReady: true },
    { key: 'kitawatch', gatewayLatencyMs: null, gatewayReady: false },
  ], {
    rekoda: '101',
    kitawatch: '202',
  });

  assert.deepEqual(result.current['101'], {
    status: 'operational',
    latencyMs: 84,
    gatewayLatencyMs: 42,
    gatewayReady: true,
  });
  assert.deepEqual(result.current['202'], {
    gatewayLatencyMs: null,
    gatewayReady: false,
  });
  assert.equal(result.services[0].description, 'Availability and response-time monitoring.');
});

test('does not attach metrics when monitor IDs are missing or ambiguous', () => {
  const payload = {
    services: [{ id: '101', name: 'Rekoda', description: 'Availability and response-time monitoring.' }],
    current: { '101': { status: 'operational' } },
  };

  const missing = attachBotGatewayMetrics(payload, [
    { key: 'rekoda', gatewayLatencyMs: 12, gatewayReady: true },
  ]);
  const ambiguous = attachBotGatewayMetrics(payload, [
    { key: 'rekoda', gatewayLatencyMs: 12, gatewayReady: true },
    { key: 'rune', gatewayLatencyMs: 18, gatewayReady: true },
  ], { rekoda: '101', rune: '101' });

  assert.deepEqual(missing.current, payload.current);
  assert.deepEqual(ambiguous.current, payload.current);
});

test('redacts monitor URLs from service and historical incident text', () => {
  const payload = {
    services: [
      { id: '101', name: 'https://private.example/health', description: 'https://private.example/health' },
      { id: '202', name: 'Public service', description: 'Old private URL: https://private.example/ping' },
    ],
    incidents: [
      { title: 'https://private.example/health experienced an outage', description: 'Private URL https://private.example/ping' },
    ],
  };

  const result = sanitizePublicStatusPayload(payload);

  assert.equal(result.services[0].name, 'Monitored service');
  assert.equal(result.services[0].description, 'Availability and response-time monitoring.');
  assert.equal(result.services[1].name, 'Public service');
  assert.equal(result.services[1].description, 'Availability and response-time monitoring.');
  assert.equal(result.incidents[0].title, 'Monitored service experienced an outage');
  assert.equal(result.incidents[0].description, 'Private URL Monitored service');
});

test('rejects invalid public status payloads', () => {
  assert.throws(() => sanitizePublicStatusPayload(null), /invalid status payload/);
  assert.throws(() => sanitizePublicStatusPayload([]), /invalid status payload/);
});
