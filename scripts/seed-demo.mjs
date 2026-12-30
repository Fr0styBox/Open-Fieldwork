#!/usr/bin/env node
// Fills a development installation with synthetic demo records so the app looks alive on first run.
//
// Everything is created through the public REST API as the bootstrap administrator, so every business rule,
// number sequence, audit entry and database constraint applies exactly as it does for real use. Nothing is inserted
// into the database directly.
//
//   pnpm demo:seed            needs a running API (pnpm dev) and a seeded administrator (pnpm db:seed)
//   pnpm demo:seed --force    add the records even when the company already has clients
//
// All names, addresses, phone numbers (555-01xx) and email addresses (example.invalid) are made up.
// Demo team members share the administrator's BOOTSTRAP_ADMIN_PASSWORD. Refused when NODE_ENV=production.
import { randomUUID } from 'node:crypto';

if (process.env.NODE_ENV === 'production') {
  console.error('Demo records are for local development only; refused when NODE_ENV=production.');
  process.exit(1);
}
const email = (process.env.BOOTSTRAP_ADMIN_EMAIL || 'admin@open-fieldwork.local').trim().toLowerCase();
const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
if (!password) {
  console.error('BOOTSTRAP_ADMIN_PASSWORD is not set. Run `pnpm setup:env`, then `pnpm demo:seed` (it reads .env).');
  process.exit(1);
}
const origin = process.env.WEB_ORIGIN || 'http://localhost:3100';
const base = (process.env.DEMO_API_URL || `http://127.0.0.1:${process.env.PORT || 4100}/api/v1`).replace(/\/$/, '');
const force = process.argv.includes('--force');

let cookie = '';
async function api(method, path, body) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.text();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    data = raw;
  }
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${raw.slice(0, 400)}`);
  return { data, headers: response.headers };
}
const get = async (path) => (await api('GET', path)).data;
const post = async (path, body = {}) => (await api('POST', path, body)).data;
const patch = async (path, body) => (await api('PATCH', path, body)).data;

/** An ISO instant `days` from today at the given UTC hour and minute. */
function at(days, hour, minute = 0) {
  const value = new Date();
  value.setUTCDate(value.getUTCDate() + days);
  value.setUTCHours(hour, minute, 0, 0);
  return value.toISOString();
}

async function waitForApi() {
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      if ((await fetch(base + '/health')).ok) return;
    } catch {
      // The API is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`The API did not answer at ${base}/health. Start it with \`pnpm dev\` first.`);
}

const team = [
  { name: 'Dana Whitfield', email: 'dana@example.invalid', role: 'OFFICE', hourlyCostCents: 3200 },
  { name: 'Marcus Reed', email: 'marcus@example.invalid', role: 'FIELD', hourlyCostCents: 2600 },
  { name: 'Priya Nair', email: 'priya@example.invalid', role: 'FIELD', hourlyCostCents: 2600 },
  { name: 'Tomas Alvarez', email: 'tomas@example.invalid', role: 'FIELD', hourlyCostCents: 2400 },
];

const catalog = [
  {
    name: 'Lawn mowing and edging',
    type: 'SERVICE',
    unitPriceCents: 6500,
    unitCostCents: 2400,
    description: 'Mow, edge and clear clippings.',
  },
  {
    name: 'Hedge trimming',
    type: 'SERVICE',
    unitPriceCents: 9000,
    unitCostCents: 3200,
    description: 'Shape and trim hedges up to 2 m.',
  },
  {
    name: 'Gutter cleaning',
    type: 'SERVICE',
    unitPriceCents: 14000,
    unitCostCents: 5200,
    description: 'Clear gutters and downpipes, flush and check flow.',
  },
  {
    name: 'Window cleaning',
    type: 'SERVICE',
    unitPriceCents: 12000,
    unitCostCents: 4200,
    description: 'Interior and exterior glass, frames and sills.',
  },
  {
    name: 'Pressure washing',
    type: 'SERVICE',
    unitPriceCents: 18000,
    unitCostCents: 6400,
    description: 'Driveways, paths and patios.',
  },
  {
    name: 'Irrigation inspection',
    type: 'SERVICE',
    unitPriceCents: 11000,
    unitCostCents: 3800,
    description: 'Test zones, heads and controller; report repairs.',
  },
  {
    name: 'Seasonal clean-up',
    type: 'SERVICE',
    unitPriceCents: 24000,
    unitCostCents: 9000,
    description: 'Leaves, beds, pruning and green-waste removal.',
  },
  {
    name: 'Mulch (bag)',
    type: 'PRODUCT',
    unitPriceCents: 900,
    unitCostCents: 520,
    description: 'Bark mulch, 50 litre bag.',
  },
  {
    name: 'Sprinkler head',
    type: 'PRODUCT',
    unitPriceCents: 1800,
    unitCostCents: 950,
    description: 'Replacement pop-up sprinkler head.',
  },
];

// Fictional people, businesses and addresses in the made-up town of Riverton.
const clients = [
  {
    name: 'Hannah Brooks',
    email: 'hannah.brooks@example.invalid',
    phone: '555-0101',
    address: '14 Alder Lane',
    postalCode: '10001',
  },
  {
    name: 'Oakridge Dental Practice',
    email: 'frontdesk@oakridge-dental.example.invalid',
    phone: '555-0102',
    address: '220 Mill Street',
    postalCode: '10002',
  },
  {
    name: 'Samuel Ortiz',
    email: 'samuel.ortiz@example.invalid',
    phone: '555-0103',
    address: '7 Birchwood Close',
    postalCode: '10003',
  },
  {
    name: 'Riverton Community Library',
    email: 'facilities@riverton-library.example.invalid',
    phone: '555-0104',
    address: '1 Library Square',
    postalCode: '10001',
  },
  {
    name: 'Grace Lindqvist',
    email: 'grace.lindqvist@example.invalid',
    phone: '555-0105',
    address: '31 Orchard Rise',
    postalCode: '10004',
  },
  {
    name: 'Harbor Cafe',
    email: 'hello@harbor-cafe.example.invalid',
    phone: '555-0106',
    address: '5 Quay Road',
    postalCode: '10002',
  },
  {
    name: 'Nikhil Menon',
    email: 'nikhil.menon@example.invalid',
    phone: '555-0107',
    address: '48 Cedar Court',
    postalCode: '10003',
  },
  {
    name: 'Maple Court Residents Association',
    email: 'committee@maple-court.example.invalid',
    phone: '555-0108',
    address: '1-24 Maple Court',
    postalCode: '10005',
  },
  {
    name: 'Elena Petrova',
    email: 'elena.petrova@example.invalid',
    phone: '555-0109',
    address: '9 Foxglove Way',
    postalCode: '10004',
  },
  {
    name: 'Brightside Nursery School',
    email: 'office@brightside-nursery.example.invalid',
    phone: '555-0110',
    address: '62 Meadow Road',
    postalCode: '10005',
  },
  {
    name: 'Owen Gallagher',
    email: 'owen.gallagher@example.invalid',
    phone: '555-0111',
    address: '3 Willow Terrace',
    postalCode: '10001',
  },
  {
    name: 'Aiko Tanaka',
    email: 'aiko.tanaka@example.invalid',
    phone: '555-0112',
    address: '27 Juniper Street',
    postalCode: '10002',
  },
];

const TAX_BPS = 800;
const line = (item, quantity = 1) => ({
  name: item.name,
  quantity,
  unitPriceCents: item.unitPriceCents,
  unitCostCents: item.unitCostCents,
});

async function main() {
  await waitForApi();
  const signedIn = await api('POST', '/auth/login', { email, password }).catch((error) => {
    throw new Error(
      `Could not sign in as ${email}. Run \`pnpm db:seed\` first and check BOOTSTRAP_ADMIN_PASSWORD. (${error.message})`,
    );
  });
  cookie = signedIn.headers.get('set-cookie').split(';')[0];

  const existing = await get('/clients');
  if (existing.length > 0 && !force) {
    console.log(
      `Demo records skipped: this company already has ${existing.length} client(s). Use --force to add them anyway.`,
    );
    return;
  }

  // Company profile
  await patch('/settings', {
    name: 'Evergreen Property Care',
    email: 'office@evergreen.example.invalid',
    phone: '555-0100',
    address: '12 Workshop Yard, Riverton 10001',
    taxBps: TAX_BPS,
  });

  // Team
  const members = [];
  for (const person of team) members.push(await post('/users', { ...person, password }));
  const field = members.filter((member) => member.role === 'FIELD');
  await post('/crews', { name: 'Grounds crew', memberIds: [field[0].id, field[1].id] });

  // Products and services
  const items = [];
  for (const product of catalog) items.push(await post('/products', product));
  const [mowing, hedges, gutters, windows, washing, irrigation, cleanup, mulch, sprinkler] = items;

  // Clients with one service property each; pnpm db:seed created the lead sources
  const sources = await get('/lead-sources');
  const heardFrom = ['Referral', 'Google', 'Referral', 'Vehicle wrap', 'Google', 'Facebook', 'Flyer', 'Referral'];
  const people = [];
  for (const [index, entry] of clients.entries()) {
    const client = await post('/clients', {
      name: entry.name,
      leadSourceId: sources.find((source) => source.name === heardFrom[index % heardFrom.length])?.id,
      email: entry.email,
      phone: entry.phone,
      billingAddress: `${entry.address}, Riverton ${entry.postalCode}`,
    });
    const property = await post(`/clients/${client.id}/properties`, {
      name: 'Main property',
      address: entry.address,
      city: 'Riverton',
      postalCode: entry.postalCode,
    });
    people.push({ client, property });
  }
  const ref = (index) => ({ clientId: people[index].client.id, propertyId: people[index].property.id });

  // New requests waiting for a reply
  await post('/requests', {
    ...ref(10),
    title: 'Overgrown back garden',
    description: 'Moved in last month. The back garden needs clearing before winter.',
  });
  const measured = await post('/requests', {
    ...ref(11),
    title: 'Quote for regular window cleaning',
    description: 'Two-storey house, about 18 windows. Monthly if the price is right.',
  });
  await post(`/requests/${measured.id}/assessment`, {
    startAt: at(2, 14),
    endAt: at(2, 15),
    assignedUserIds: [field[2].id],
  });
  await post('/requests', {
    ...ref(5),
    title: 'Patio and entrance pressure wash',
    description: 'Before the spring opening. Early morning access only.',
  });

  // Quotes: two drafts, two waiting for the client, two approved and converted to jobs
  const quote = (index, title, lineItems, extra = {}) =>
    post('/quotes', { ...ref(index), title, lineItems, taxBps: TAX_BPS, ...extra });
  await quote(8, 'Spring garden refresh', [line(cleanup), line(mulch, 12), line(hedges)]);
  await quote(6, 'Irrigation repair', [line(irrigation), line(sprinkler, 4)]);
  for (const draft of [
    await quote(3, 'Library grounds: quarterly maintenance', [line(mowing, 3), line(hedges, 2), line(cleanup)], {
      discountCents: 2500,
    }),
    await quote(9, 'Playground surface and path wash', [line(washing, 2), line(gutters)]),
  ])
    await post(`/quotes/${draft.id}/transition`, { action: 'send' });
  const approvedJobs = [];
  for (const draft of [
    await quote(1, 'Practice exterior: windows and gutters', [line(windows, 2), line(gutters)]),
    await quote(7, 'Maple Court shared gardens', [line(mowing, 4), line(hedges, 3), line(mulch, 20)], {
      discountCents: 5000,
    }),
  ]) {
    await post(`/quotes/${draft.id}/transition`, { action: 'send' });
    await post(`/quotes/${draft.id}/transition`, { action: 'approve' });
    approvedJobs.push(await post(`/quotes/${draft.id}/convert`, {}));
  }

  // Jobs created directly
  const job = (index, title, lineItems) => post('/jobs', { ...ref(index), title, lineItems, taxBps: TAX_BPS });
  const visit = (work, days, hour, hours, assignees) =>
    post(`/jobs/${work.id}/visits`, {
      startAt: at(days, hour),
      endAt: at(days, hour + hours),
      assignedUserIds: assignees.map((member) => member.id),
    });

  // Finished work: completed visits, invoices and payments
  const finished = [
    {
      index: 0,
      title: 'Lawn mowing and hedge trim',
      items: [line(mowing), line(hedges)],
      days: -9,
      crew: [field[0]],
      payment: 'full',
      method: 'CARD',
    },
    {
      index: 2,
      title: 'Gutter clean before winter',
      items: [line(gutters)],
      days: -7,
      crew: [field[1]],
      payment: 'full',
      method: 'BANK_TRANSFER',
    },
    {
      index: 4,
      title: 'Window cleaning',
      items: [line(windows)],
      days: -6,
      crew: [field[2]],
      payment: 'part',
      method: 'CASH',
    },
    {
      index: 5,
      title: 'Terrace pressure wash',
      items: [line(washing)],
      days: -4,
      crew: [field[0], field[2]],
      payment: 'none',
    },
    { index: 3, title: 'Library lawn care', items: [line(mowing, 2)], days: -3, crew: [field[1]], payment: 'none' },
    {
      index: 6,
      title: 'Autumn clean-up',
      items: [line(cleanup), line(mulch, 6)],
      days: -2,
      crew: [field[0], field[1]],
      payment: 'draft',
    },
  ];
  for (const [position, entry] of finished.entries()) {
    const work = await job(entry.index, entry.title, entry.items);
    const done = await visit(work, entry.days, 9 + (position % 3), 2, entry.crew);
    if (position % 2 === 0)
      await post('/expenses', {
        name: 'Fuel and disposal fees',
        amountCents: 1800 + position * 350,
        expenseDate: at(entry.days, 12).slice(0, 10),
        jobId: work.id,
        reimbursableToId: entry.crew[0].id,
        idempotencyKey: randomUUID(),
      });
    await patch(`/visits/${done.id}`, { status: 'COMPLETED' });
    await post(`/jobs/${work.id}/complete`, {});
    const invoice = await post(`/jobs/${work.id}/invoice`, {});
    if (entry.payment === 'draft') continue;
    const issued = await post(`/invoices/${invoice.id}/issue`, {});
    if (entry.payment === 'none') continue;
    const amountCents = entry.payment === 'full' ? issued.totalCents : Math.round(issued.totalCents / 2);
    await post(`/invoices/${invoice.id}/payments`, {
      amountCents,
      method: entry.method,
      reference: 'Demo payment',
      idempotencyKey: randomUUID(),
    });
  }

  // Work on the schedule for today and the days ahead
  const upcoming = [
    {
      index: 0,
      title: 'Fortnightly lawn care',
      items: [line(mowing)],
      slots: [
        [0, 9, 1, [field[0]]],
        [14, 9, 1, [field[0]]],
      ],
    },
    {
      index: 9,
      title: 'Nursery grounds tidy',
      items: [line(mowing), line(hedges)],
      slots: [[0, 11, 2, [field[1], field[2]]]],
    },
    { index: 11, title: 'Window cleaning', items: [line(windows)], slots: [[0, 14, 2, [field[2]]]] },
    { index: 8, title: 'Irrigation inspection', items: [line(irrigation)], slots: [[1, 10, 1, [field[1]]]] },
    {
      index: 10,
      title: 'Back garden clearance',
      items: [line(cleanup), line(hedges)],
      slots: [[2, 9, 4, [field[0], field[1]]]],
    },
    { index: 2, title: 'Driveway pressure wash', items: [line(washing)], slots: [[3, 13, 2, [field[2]]]] },
    { index: 4, title: 'Hedge trimming', items: [line(hedges, 2)], slots: [[4, 10, 2, [field[0]]]] },
  ];
  for (const entry of upcoming) {
    const work = await job(entry.index, entry.title, entry.items);
    for (const [days, hour, hours, crew] of entry.slots) await visit(work, days, hour, hours, crew);
  }
  await visit(approvedJobs[0], 1, 13, 3, [field[0], field[2]]);
  await visit(approvedJobs[1], 5, 9, 5, [field[0], field[1], field[2]]);

  const counts = {
    clients: (await get('/clients')).length,
    quotes: (await get('/quotes')).length,
    jobs: (await get('/jobs')).length,
    invoices: (await get('/invoices')).length,
  };
  console.log(
    `Demo records created: ${counts.clients} clients, ${counts.quotes} quotes, ${counts.jobs} jobs, ${counts.invoices} invoices, ` +
      `${catalog.length} catalog items and ${team.length} team members (they sign in with the administrator's password).`,
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
