import assert from 'node:assert/strict';
import test from 'node:test';
import { FakeMapsAdapter } from './fake-maps.adapter';
import { GoogleMapsAdapter } from './google-maps.adapter';
import { addressQuery, geocodeExpiry, haversineMeters, regionHint, roundLatLng, validLatLng } from './maps-policy';
import { mapsConfig, MapsProviderError } from './maps-provider';

const serverKey = 'test-maps-server-key-not-a-real-key',
  browserKey = 'test-maps-browser-key-not-a-real-key';

test('maps are off unless configured; fake is refused in production; google needs both keys', () => {
  assert.deepEqual(mapsConfig({}), { mode: 'off' });
  assert.deepEqual(mapsConfig({ MAPS_MODE: ' OFF ' }), { mode: 'off' });
  assert.deepEqual(mapsConfig({ MAPS_MODE: 'fake', NODE_ENV: 'test' }), { mode: 'fake' });
  assert.throws(() => mapsConfig({ MAPS_MODE: 'fake', NODE_ENV: 'production' }), /for tests and local development/);
  assert.throws(() => mapsConfig({ MAPS_MODE: 'mapbox' }), /MAPS_MODE must be off, fake or google/);
  assert.deepEqual(
    mapsConfig({ MAPS_MODE: 'google', GOOGLE_MAPS_SERVER_KEY: serverKey, GOOGLE_MAPS_BROWSER_KEY: browserKey }),
    { mode: 'google', serverKey, browserKey },
  );
  assert.equal(
    mapsConfig({
      MAPS_MODE: 'google',
      GOOGLE_MAPS_SERVER_KEY: serverKey,
      GOOGLE_MAPS_BROWSER_KEY: browserKey,
      GOOGLE_MAPS_MAP_ID: 'abc123',
    }).mapId,
    'abc123',
  );
  // The message names the variable, never the value.
  for (const env of [
    { GOOGLE_MAPS_BROWSER_KEY: browserKey },
    { GOOGLE_MAPS_SERVER_KEY: 'short', GOOGLE_MAPS_BROWSER_KEY: browserKey },
  ]) {
    assert.throws(
      () => mapsConfig({ MAPS_MODE: 'google', ...env }),
      (error: Error) =>
        /GOOGLE_MAPS_SERVER_KEY is missing or malformed/.test(error.message) && !error.message.includes('short'),
    );
  }
  assert.throws(
    () => mapsConfig({ MAPS_MODE: 'google', GOOGLE_MAPS_SERVER_KEY: serverKey }),
    /GOOGLE_MAPS_BROWSER_KEY/,
  );
  assert.throws(
    () =>
      mapsConfig({
        MAPS_MODE: 'google',
        GOOGLE_MAPS_SERVER_KEY: serverKey,
        GOOGLE_MAPS_BROWSER_KEY: browserKey,
        GOOGLE_MAPS_MAP_ID: 'a b',
      }),
    /GOOGLE_MAPS_MAP_ID/,
  );
});

test('address text, region hints, coordinates and the 30-day limit', () => {
  assert.equal(
    addressQuery({ address: ' 12  Lake Road ', city: 'Kochi', postalCode: '682001' }),
    '12 Lake Road, Kochi, 682001',
  );
  assert.equal(addressQuery({ address: 'Villa 4', city: null, postalCode: '' }), 'Villa 4');
  assert.equal(addressQuery({ address: ' ', city: null }), null);
  assert.equal(regionHint('AE'), 'ae');
  assert.equal(regionHint('GB'), 'uk');
  assert.equal(regionHint(null), undefined);
  assert.equal(regionHint('uae'), undefined);
  assert.ok(validLatLng({ latitude: 25.2, longitude: 55.27 }));
  for (const bad of [
    { latitude: 91, longitude: 0 },
    { latitude: 0, longitude: -181 },
    { latitude: Number.NaN, longitude: 0 },
    { latitude: 0 },
    null,
  ])
    assert.equal(validLatLng(bad as never), false);
  assert.deepEqual(roundLatLng({ latitude: 25.20481234, longitude: 55.27079999 }), {
    latitude: 25.204812,
    longitude: 55.2708,
  });
  assert.equal(geocodeExpiry(new Date('2026-10-31T00:00:00Z')).toISOString(), '2026-10-01T00:00:00.000Z');
  // Dubai to Abu Dhabi is about 120 km in a straight line.
  const km =
    haversineMeters({ latitude: 25.2048, longitude: 55.2708 }, { latitude: 24.4539, longitude: 54.3773 }) / 1000;
  assert.ok(km > 115 && km < 125, `${km}`);
});

test('the fake adapter is stable, labelled as test results, and can fail on purpose', async () => {
  const fake = new FakeMapsAdapter();
  assert.deepEqual(fake.capabilities, { geocode: true, driveTimes: true, tiles: false, test: true });
  const a = await fake.geocode({ address: '12 Lake Road, Kochi', region: 'in' }),
    b = await fake.geocode({ address: '12  lake road, KOCHI', region: 'in' });
  assert.deepEqual(a, b, 'the same address lands in the same place');
  assert.ok(
    a.found &&
      Math.abs(a.latitude - 9.9312) < 0.14 &&
      Math.abs(a.longitude - 76.2673) < 0.14 &&
      a.placeId?.startsWith('fake:'),
  );
  const dubai = await fake.geocode({ address: 'Villa 4, Jumeirah', region: 'ae' });
  assert.ok(dubai.found && Math.abs(dubai.latitude - 25.2048) < 0.14);
  assert.deepEqual(await fake.geocode({ address: '1 Nowhere Lane' }), { found: false });
  await assert.rejects(
    fake.geocode({ address: 'provider-down street' }),
    (error: MapsProviderError) => error.code === 'UNAVAILABLE',
  );
  const legs = await fake.driveTimes(
    [{ latitude: 25.2048, longitude: 55.2708 }],
    [
      { latitude: 25.2048, longitude: 55.2708 },
      { latitude: 24.4539, longitude: 54.3773 },
    ],
  );
  assert.deepEqual(legs[0], { originIndex: 0, destinationIndex: 0, meters: 0, seconds: 0 });
  assert.ok(legs[1].meters! > 150_000 && Math.abs(legs[1].seconds! - legs[1].meters! / (40_000 / 3600)) < 1);
  assert.deepEqual(fake.calls, { geocode: 5, driveTimes: 1 });
});

type Call = { url: string; init: RequestInit };
const respond = (status: number, body: unknown) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
function google(answer: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return answer({ url: String(url), init });
  }) as typeof fetch;
  return { adapter: new GoogleMapsAdapter(serverKey, fetcher, 50), calls };
}

test('the Google adapter sends a geocoding request with the server key and reads the first result', async () => {
  const { adapter, calls } = google(() =>
    respond(200, {
      status: 'OK',
      results: [
        { place_id: 'ChIJ-test', geometry: { location: { lat: 25.2048, lng: 55.2708 } } },
        { place_id: 'other', geometry: { location: { lat: 1, lng: 1 } } },
      ],
    }),
  );
  assert.deepEqual(await adapter.geocode({ address: 'Villa 4, Jumeirah, Dubai', region: 'ae' }), {
    found: true,
    latitude: 25.2048,
    longitude: 55.2708,
    placeId: 'ChIJ-test',
  });
  const url = new URL(calls[0].url);
  assert.equal(url.origin + url.pathname, 'https://maps.googleapis.com/maps/api/geocode/json');
  assert.deepEqual(
    [
      url.searchParams.get('address'),
      url.searchParams.get('region'),
      url.searchParams.get('key'),
      calls[0].init.method,
    ],
    ['Villa 4, Jumeirah, Dubai', 'ae', serverKey, 'GET'],
  );
  assert.ok(calls[0].init.signal, 'every call has a timeout');
});

test('Google geocoding answers become found, not found or a safe failure code', async () => {
  const outcome = async (response: () => Response | Promise<Response>) => {
    const { adapter } = google(response);
    try {
      return await adapter.geocode({ address: 'x street' });
    } catch (error) {
      assert.ok(error instanceof MapsProviderError);
      assert.ok(!error.message.includes(serverKey));
      return error.code;
    }
  };
  assert.deepEqual(await outcome(() => respond(200, { status: 'ZERO_RESULTS', results: [] })), { found: false });
  assert.equal(
    await outcome(() => respond(200, { status: 'OVER_QUERY_LIMIT', error_message: `key ${serverKey}` })),
    'RATE_LIMITED',
  );
  assert.equal(
    await outcome(() => respond(200, { status: 'REQUEST_DENIED', error_message: 'The provided API key is invalid.' })),
    'DENIED',
  );
  assert.equal(await outcome(() => respond(200, { status: 'INVALID_REQUEST' })), 'INVALID');
  assert.equal(await outcome(() => respond(200, { status: 'UNKNOWN_ERROR' })), 'UNAVAILABLE');
  assert.equal(
    await outcome(() => respond(200, { status: 'OK', results: [{ geometry: { location: { lat: 'x', lng: 2 } } }] })),
    'UNAVAILABLE',
  );
  assert.equal(await outcome(() => respond(429, {})), 'RATE_LIMITED');
  assert.equal(await outcome(() => respond(403, {})), 'DENIED');
  assert.equal(await outcome(() => respond(500, {})), 'UNAVAILABLE');
  assert.equal(await outcome(() => respond(200, '<html>')), 'UNAVAILABLE');
  assert.equal(
    await outcome(() => {
      throw new TypeError('fetch failed');
    }),
    'UNAVAILABLE',
  );
  assert.equal(
    await outcome(
      () =>
        new Promise<Response>((_, reject) =>
          setTimeout(() => {
            const error = new Error('timed out');
            error.name = 'TimeoutError';
            reject(error);
          }, 5),
        ),
    ),
    'TIMEOUT',
  );
});

test('the Google adapter asks the Routes API for a drive matrix without live traffic and reads each element', async () => {
  const { adapter, calls } = google(() =>
    respond(200, [
      {
        originIndex: 0,
        destinationIndex: 1,
        status: {},
        distanceMeters: 15230,
        duration: '1260s',
        condition: 'ROUTE_EXISTS',
      },
      { destinationIndex: 0, status: {}, duration: '0s', condition: 'ROUTE_EXISTS' },
      { originIndex: 0, destinationIndex: 2, status: {}, condition: 'ROUTE_NOT_FOUND' },
      { originIndex: 0, destinationIndex: 3, status: { code: 3, message: 'bad' } },
      { originIndex: 9, destinationIndex: 0, duration: '5s', condition: 'ROUTE_EXISTS' },
    ]),
  );
  const here = { latitude: 25.2048, longitude: 55.2708 };
  const legs = await adapter.driveTimes(
    [here],
    [
      here,
      { latitude: 25.1, longitude: 55.2 },
      { latitude: 25.3, longitude: 55.3 },
      { latitude: 25.4, longitude: 55.4 },
    ],
  );
  assert.deepEqual(
    legs,
    [
      { originIndex: 0, destinationIndex: 1, seconds: 1260, meters: 15230 },
      { originIndex: 0, destinationIndex: 0, seconds: 0, meters: 0 },
      { originIndex: 0, destinationIndex: 2, seconds: null, meters: null },
      { originIndex: 0, destinationIndex: 3, seconds: null, meters: null },
    ],
    'an index outside the request is ignored',
  );
  assert.equal(calls[0].url, 'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix');
  const headers = calls[0].init.headers as Record<string, string>;
  assert.deepEqual(
    [calls[0].init.method, headers['X-Goog-Api-Key'], headers['X-Goog-FieldMask']],
    ['POST', serverKey, 'originIndex,destinationIndex,duration,distanceMeters,status,condition'],
  );
  const body = JSON.parse(String(calls[0].init.body));
  assert.deepEqual(
    [body.travelMode, body.routingPreference, body.origins[0]],
    ['DRIVE', 'TRAFFIC_UNAWARE', { waypoint: { location: { latLng: here } } }],
  );
  assert.equal(body.destinations.length, 4);
  assert.deepEqual(await adapter.driveTimes([], [here]), []);
  await assert.rejects(
    adapter.driveTimes(
      Array.from({ length: 26 }, () => here),
      [here],
    ),
    (error: MapsProviderError) => error.code === 'INVALID',
  );
  assert.equal(calls.length, 1, 'nothing is sent for an empty or oversized matrix');
});
