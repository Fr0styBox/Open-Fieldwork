# Maps, geocoding and property pins

Properties can carry a map pin, found from the address or placed by staff. The pins drive the property page's Location card, the schedule's map drawer, drive times when finding a time, and the Insights revenue heatmap. Open Fieldwork uses **Google Maps Platform**, supplied by the operator, for maps, geocoding and drive time. How providers are connected: [integrations](../architecture/integrations.md).

The pieces:

- a provider boundary with a Google adapter and a fake adapter;
- property locations and the 30-day rule;
- the property page's Location card;
- the schedule's map drawer and find-a-time drive times ([visit scheduling](visit-scheduling.md));
- the Insights revenue heatmap ([insights](insights.md)), which draws circles from property pins and makes no provider call of its own.

Route optimization is not supported.

**Not verified against Google.** Live calls and the map need the operator's own Google Cloud project, keys and billing. The Google adapter is checked against recorded request and response shapes only (`apps/api/src/maps/maps.test.ts`).

## Modes

Deployment settings, never company settings ([configuration](../getting-started/configuration.md)):

| `MAPS_MODE`     | What happens                                                                                                                                                                                               |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `off` (default) | No map and no lookups. Pins can be placed by entering coordinates, and Google Maps links still open the address.                                                                                           |
| `fake`          | Made-up test locations, with no network. For tests and local development; **refused when `NODE_ENV=production`**. Screens label them as test locations and draw them on a plain grid, never on a real map. |
| `google`        | Needs `GOOGLE_MAPS_SERVER_KEY` and `GOOGLE_MAPS_BROWSER_KEY`. `GOOGLE_MAPS_MAP_ID` is optional; without it the map uses Google's demonstration map ID, which is for testing.                               |

A wrong setting stops the API at start (an unknown mode, `fake` in production, or `google` with a missing or malformed key). The message names the variable, never its value.

Keys:

- **Server key:** the Geocoding API and the Routes API. Used only by the API server, never logged, stored or returned. Restrict it in Google Cloud to those two APIs and to the server's address.
- **Browser key:** the Maps JavaScript API. Browsers receive it by design (`GET /maps/config`), so its protection is Google Cloud's restriction to that API and to the site's address.

`MAPS_SWEEP_INTERVAL_MS` (default 60000; 0 turns it off) sets how often waiting addresses are looked up.

## Property locations

Columns on `Property` (migrations 100 and 101): `latitude`, `longitude`, `locationSource`, `locatedAt`, `locationPlaceId`.

| `locationSource` | Meaning                                                   | Kept                                            |
| ---------------- | --------------------------------------------------------- | ----------------------------------------------- |
| none             | No pin yet                                                | —                                               |
| `MANUAL`         | Placed by staff (typed, or this device's location)        | Until the address changes or someone removes it |
| `GEOCODED`       | Found from the address by the provider, with its place id | **30 days**, then deleted and looked up again   |
| `NOT_FOUND`      | The provider found nothing for this address               | 30 days, then tried again                       |

**The 30-day rule.** Google Maps Platform's service terms allow latitude and longitude from the Geocoding API to be cached temporarily, for up to 30 consecutive calendar days; place ids may be kept. Operators should check the current terms before activation. The hourly expiry runs in every mode, so provider results never outlive the rule, even after maps are turned off. A pin placed by hand is the company's own data and is not affected.

The database enforces the following (`Property_location_check`, `Property_location_reset`):

- no location, a not-found lookup, or a complete pin;
- coordinates in range, and not NaN or infinite;
- a time on every result;
- a place id only on a provider pin;
- a changed address, city or postal code clears the pin, on every path, including a pin written in the same statement.

## Lookups

- **Background:** every minute, up to 20 properties without a location, of clients that are not archived, oldest change first.
- **On demand:** `POST /properties/:id/locate`.
- **Query:** the street, city and postal code, with the company's country as the region hint (`GB` → `uk`).
- **No lock held:** no database transaction is held during the call. The result is saved only if the address is unchanged and nobody placed a pin meanwhile.
- **Audit:** `property.located` with `{source, provider}`; the sweep is the system (no actor).
- **Failures:** the provider's answers become safe codes: `TIMEOUT`, `RATE_LIMITED`, `DENIED`, `INVALID` or `UNAVAILABLE`. A failure stores nothing, so the property is tried again later. The background lookups then pause (an hour after `DENIED`, five minutes otherwise) instead of trying every address. An invalid query is recorded as not found.
- **Drive times:** the adapter asks the Routes API's `computeRouteMatrix` for driving times without live traffic, at most 25 × 25 points per call. Find a time uses two small matrices per answer and never stores or caches them; Google's Routes policies allow caching only of place ids.

## Routes

| Route                                                | Who                           | Answer                                                                                                                                                                                             |
| ---------------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /maps/config`                                   | Every signed-in staff user    | `{mode, configured, test, tiles, driveTimes, browserKey, mapId, retentionDays}`                                                                                                                    |
| `PUT /properties/:id/location {latitude, longitude}` | Office staff who edit clients | Saves a `MANUAL` pin (rounded to six decimals); audit `property.location_set` with the source only, never the coordinates                                                                          |
| `DELETE /properties/:id/location`                    | The same                      | Removes any pin; audit `property.location_cleared`. With maps set up, the address is looked up again                                                                                               |
| `POST /properties/:id/locate`                        | The same                      | `{outcome: FOUND or NOT_FOUND, …location}`. Refusals: 409 `MAPS_NOT_CONFIGURED`, 409 `LOCATION_MANUAL` (remove the pin first), 409 `LOCATION_CHANGED`, 503 `MAPS_UNAVAILABLE` with a safe `reason` |

The pin routes take a strict body (`{}` for the last two). Field users, office users without client editing, and users with client name and address only are refused (403). Another company's property is 404. The property's own routes return the location columns with the property.

## Web

The property page has a **Location** card. It shows:

- **The map:**
  - Google Maps, where an editor can drag the pin;
  - the test grid in fake mode, labeled "not a real map";
  - nothing when maps are off.
- **The pin:** its coordinates and where it came from. A found pin is labeled by the provider that found it (test place ids start with `fake:`), not by today's setting. The text "Google Maps" names the source when Google data shows without a map.
- **Editors' actions:**
  - Enter or Change coordinates (one box or two; "Use my current location" asks the browser first);
  - Find from address (when maps are set up and the pin was not placed by hand);
  - Remove pin.
- **Links for everyone:** "Open in Google Maps" and "Directions". These are keyless [Google Maps URLs](https://developers.google.com/maps/documentation/urls/get-started) opened in a new tab, using the pin, or the address without one. Like the WhatsApp button, the person chooses to open them.

The card updates in place, and the page keeps its scroll position.

The schedule's **Map** drawer draws the appointments in view with these pins; see [visit scheduling](visit-scheduling.md). Visit and assessment lists carry each property's `latitude`, `longitude` and `locationSource`, including for users with client name and address only: the pin is part of the service address they already see.

## Privacy

What leaves Open Fieldwork, and only with `MAPS_MODE=google` unless stated:

- **To the Geocoding API:** each property's street, city and postal code, and the company's country. No client names, phone numbers, emails, notes or access notes.
- **To the Routes API:** coordinates only.
- **In the browser:** the Maps JavaScript API loads from Google. Google then sees the viewer's IP address and the map area shown.
- **Google Maps links (every mode):** they send the coordinates or the address to Google when someone opens them.

Before activation, the operator's privacy notice should name Google as a processor of service addresses ([legal documents](legal-documents.md)).

## Cost

Each property is looked up about once a month (the 30-day rule), plus after every address change. A map is shown only on screens that have one. Check Google's current pricing and free usage before activation, and set quotas on both keys.

## Tests

- `apps/api/src/maps/maps.test.ts`: configuration and its refusals; address text, region hints, the 30-day limit and coordinates; the fake adapter; the Google adapter's geocoding and route-matrix requests, answers and safe failure codes.
- `apps/web/tests/maps.test.cjs`: links, labels (by the provider that found the pin), typed coordinates, and the test grid's layout.
- `tests/integration/maps.test.mjs`, against the API with maps off and in fake mode:
  - the configuration, pins by hand, checks and refusals by role and company;
  - lookups, a hand-placed pin kept, and a changed address clearing the pin;
  - not found versus provider failure;
  - the sweep, archived clients, the 30-day expiry and re-lookup, expiry with maps off, and the pause after a failure.
- `tests/migrations/property-location.mjs`: the database rules.
- The authorization sweeps cover the routes.
