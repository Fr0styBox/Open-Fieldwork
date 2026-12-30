import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { renderDocumentPdf } = require('../apps/api/dist/documents/pdf-renderer.js');
const out = new URL('../output/pdf/', import.meta.url);
await mkdir(out, { recursive: true });
const when = new Date('2026-10-15T08:00:00Z');
const common = {
  number: 1042,
  createdAt: when,
  dueAt: new Date('2026-10-29T08:00:00Z'),
  generatedAt: when,
  company: {
    name: 'Greenway Property Services',
    email: 'hello@greenway.example.test',
    phone: '+91 44 5550 0100',
    address: '12 Garden Road\nChennai 600001',
    currency: 'INR',
    timeZone: 'Asia/Kolkata',
  },
  client: {
    name: 'Zoë García / कविता / தமிழ்',
    email: 'zoe@example.test',
    phone: '+91 44 5550 0190',
    billingAddress: '26 Park Street\nChennai 600002',
  },
  property: { name: 'Park Street residence', address: '26 Park Street', city: 'Chennai', postalCode: '600002' },
};
const quote = {
  ...common,
  kind: 'quote',
  status: 'AWAITING_RESPONSE',
  issuedAt: when,
  lineItems: [
    {
      name: 'Seasonal garden care and irrigation inspection',
      quantity: '2',
      unitPriceCents: 125000,
      taxable: true,
      totalCents: 250000,
    },
    { name: 'Mulch delivery', quantity: '1', unitPriceCents: 50000, taxable: false, totalCents: 50000 },
  ],
  subtotalCents: 300000,
  discountCents: 60000,
  taxBps: 1800,
  taxCents: 43200,
  totalCents: 283200,
};
const items = Array.from({ length: 32 }, (_, index) => ({
  name:
    index === 10
      ? 'Extended service: careful seasonal pruning and planting around the courtyard, inspection of each irrigation zone, and cleanup of the designated garden beds following the scheduled maintenance visit'
      : `Scheduled grounds maintenance - visit ${String(index + 1).padStart(2, '0')}`,
  quantity: '1.5',
  unitPriceCents: 20000,
  taxable: index % 3 !== 0,
  totalCents: 30000,
  serviceDate: new Date(Date.UTC(2026, 8, index + 1, 8)),
}));
const invoice = {
  ...common,
  number: 2078,
  kind: 'invoice',
  status: 'PARTIALLY_PAID',
  issuedAt: when,
  lineItems: items,
  subtotalCents: 960000,
  discountCents: 40000,
  taxBps: 1800,
  taxCents: 113400,
  totalCents: 1033400,
  paidCents: 300000,
  payments: [
    { amountCents: 200000, method: 'BANK_TRANSFER', createdAt: new Date('2026-10-10T08:00:00Z') },
    { amountCents: 100000, method: 'CASH', createdAt: new Date('2026-10-12T08:00:00Z') },
  ],
};
for (const [name, data] of [
  ['quote-specimen.pdf', quote],
  ['invoice-specimen.pdf', invoice],
]) {
  const target = new URL(name, out);
  await writeFile(target, await renderDocumentPdf(data));
  process.stdout.write(`${fileURLToPath(target)}\n`);
}
