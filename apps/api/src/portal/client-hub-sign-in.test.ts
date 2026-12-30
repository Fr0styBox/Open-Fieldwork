import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UnauthorizedException } from '@nestjs/common';
import { newHubKey, signInInput, signInReply, signInUrl, validHubKey } from './client-hub-sign-in';
import { assertActivePortalAccess } from './portal.service';

// The public client hub sign-in page (docs/features/client-hub-sign-in.md).
test('sign-in page keys are 32 lowercase hex characters, freshly random each time', () => {
  const key = newHubKey();
  assert.ok(validHubKey(key));
  assert.notEqual(newHubKey(), key);
  for (const bad of ['', key.toUpperCase(), key.slice(1), `${key}0`, '../settings', 42, null])
    assert.equal(validHubKey(bad), false, String(bad));
  assert.match(signInUrl(key), new RegExp(`/client-hub/${key}$`));
});

test('the email is trimmed and lowercased; anything else is refused', () => {
  assert.deepEqual(signInInput.parse({ email: '  Rowan.Client@Example.INVALID ' }), {
    email: 'rowan.client@example.invalid',
  });
  for (const body of [
    {},
    { email: 'not-an-address' },
    { email: `${'a'.repeat(320)}@example.invalid` },
    { email: 'a@example.invalid', clientId: 'x' },
  ])
    assert.equal(signInInput.safeParse(body).success, false, JSON.stringify(body).slice(0, 60));
});

test('the answer names the company but never says whether the address matched', () => {
  const reply = signInReply('Larch Gardens');
  assert.match(
    reply,
    /^If this email address belongs to a client of Larch Gardens, a link to your client hub is on its way\./,
  );
  assert.doesNotMatch(reply, /not found|no client|unknown/i);
});

test('an expired or replaced link points to the company sign-in page; an unknown or foreign one does not', () => {
  const key = newHubKey();
  const access = (
    change: Partial<{
      revokedAt: Date | null;
      expiresAt: Date;
      clientCompany: string;
      company: { clientHubKey: string } | undefined;
    }>,
  ) => ({
    revokedAt: change.revokedAt ?? null,
    expiresAt: change.expiresAt ?? new Date(Date.now() + 60_000),
    companyId: 'company-a',
    client: { archived: false, companyId: change.clientCompany ?? 'company-a' },
    company: 'company' in change ? change.company : { clientHubKey: key },
  });
  const failure = (value: Parameters<typeof assertActivePortalAccess>[0]) => {
    try {
      assertActivePortalAccess(value);
    } catch (error) {
      assert.ok(error instanceof UnauthorizedException);
      return error.getResponse() as { code?: string; signIn?: string; message: string };
    }
    throw new Error('expected the link to be refused');
  };
  assert.doesNotThrow(() => assertActivePortalAccess(access({})));
  for (const expired of [access({ expiresAt: new Date(Date.now() - 1) }), access({ revokedAt: new Date() })]) {
    assert.deepEqual(failure(expired), {
      code: 'PORTAL_LINK_EXPIRED',
      message:
        'This client hub link has expired or was replaced by a newer one. Enter your email address to get a new link.',
      signIn: key,
    });
  }
  assert.equal(failure(null).signIn, undefined);
  assert.equal(failure(access({ revokedAt: new Date(), clientCompany: 'company-b' })).signIn, undefined);
  assert.equal(failure(access({ revokedAt: new Date(), company: undefined })).signIn, undefined);
});
