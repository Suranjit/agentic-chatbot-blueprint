import { SignJWT, exportJWK, generateKeyPair, type JWK } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { TokenRejectedError, cognitoIssuer, createCognitoVerifier } from '../src/index.js';

const region = 'us-east-1';
const pool = 'us-east-1_TEST';
const clientId = 'client-123';
const issuer = cognitoIssuer(region, pool);
const endpoint = 'https://127.0.0.1:9297';

let privateKey: CryptoKey;
let jwk: JWK;

beforeAll(async () => {
  const kp = await generateKeyPair('RS256', { extractable: true });
  privateKey = kp.privateKey;
  jwk = { ...(await exportJWK(kp.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
});

/** A fake endpoint serving discovery + JWKS, recording every URL requested. */
function fakeFetch(
  seen: string[],
  discoveryIssuer = issuer,
  jwksUri = `${endpoint}/${pool}/jwks`,
): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    seen.push(url);
    if (url === `${endpoint}/${pool}/.well-known/openid-configuration`) {
      return Response.json({ issuer: discoveryIssuer, jwks_uri: jwksUri });
    }
    if (url === `${endpoint}/${pool}/jwks`) return Response.json({ keys: [jwk] });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

const token = (claims: Record<string, unknown>, iss = issuer) =>
  new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(iss)
    .setSubject('user-1')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);

const idClaims = { token_use: 'id', aud: clientId, 'custom:tenant': 'tenant-a' };

describe('createCognitoVerifier', () => {
  it('verifies an ID token using keys found via discovery on the configured endpoint', async () => {
    const seen: string[] = [];
    const verify = createCognitoVerifier({
      region,
      userPoolId: pool,
      clientId,
      endpointUrl: endpoint,
      fetch: fakeFetch(seen),
    });
    const id = await verify(await token(idClaims));
    expect(id).toMatchObject({ subject: 'user-1', tenant: 'tenant-a', tokenUse: 'id' });
    // Never reaches the public Cognito host when an endpoint is configured.
    expect(seen.every((u) => u.startsWith(endpoint))).toBe(true);
  });

  it('accepts access tokens by client_id', async () => {
    const verify = createCognitoVerifier({
      region,
      userPoolId: pool,
      clientId,
      endpointUrl: endpoint,
      fetch: fakeFetch([]),
    });
    const id = await verify(
      await token({ token_use: 'access', client_id: clientId, 'custom:tenant': 't' }),
    );
    expect(id.tokenUse).toBe('access');
  });

  it.each([
    ['wrong audience', { ...idClaims, aud: 'other' }],
    ['missing tenant', { token_use: 'id', aud: clientId }],
    ['unknown token_use', { ...idClaims, token_use: 'refresh' }],
  ])('rejects %s', async (_name, claims) => {
    const verify = createCognitoVerifier({
      region,
      userPoolId: pool,
      clientId,
      endpointUrl: endpoint,
      fetch: fakeFetch([]),
    });
    await expect(verify(await token(claims))).rejects.toBeInstanceOf(TokenRejectedError);
  });

  it('rejects a token from another issuer', async () => {
    const verify = createCognitoVerifier({
      region,
      userPoolId: pool,
      clientId,
      endpointUrl: endpoint,
      fetch: fakeFetch([]),
    });
    await expect(
      verify(await token(idClaims, cognitoIssuer(region, 'us-east-1_OTHER'))),
    ).rejects.toBeInstanceOf(TokenRejectedError);
  });

  it('refuses keys when discovery names a different issuer', async () => {
    const verify = createCognitoVerifier({
      region,
      userPoolId: pool,
      clientId,
      endpointUrl: endpoint,
      fetch: fakeFetch([], 'https://evil.example/pool'),
    });
    await expect(verify(await token(idClaims))).rejects.toThrow(/issuer mismatch/);
  });

  it('accepts discovery that names the endpoint as issuer (AWS Emulator 1.0.1340+)', async () => {
    const verify = createCognitoVerifier({
      region,
      userPoolId: pool,
      clientId,
      endpointUrl: endpoint,
      fetch: fakeFetch([], `${endpoint}/${pool}`),
    });
    await expect(verify(await token(idClaims))).resolves.toMatchObject({ tenant: 'tenant-a' });
  });

  it('accepts tokens issued by the emulator endpoint (AWS Emulator 1.0.1502+)', async () => {
    const emulatorIssuer = `${endpoint}/${pool}`;
    const verify = createCognitoVerifier({
      region,
      userPoolId: pool,
      clientId,
      endpointUrl: endpoint,
      fetch: fakeFetch([], emulatorIssuer),
    });
    await expect(verify(await token(idClaims, emulatorIssuer))).resolves.toMatchObject({
      tenant: 'tenant-a',
    });
  });

  it('accepts only the real Cognito issuer when no endpoint is configured (AWS)', async () => {
    const onAws: typeof fetch = (async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return Response.json({ issuer, jwks_uri: `${issuer}/jwks` });
      }
      if (url === `${issuer}/jwks`) return Response.json({ keys: [jwk] });
      return new Response('not found', { status: 404 });
    }) as typeof fetch;
    const verify = createCognitoVerifier({ region, userPoolId: pool, clientId, fetch: onAws });
    await expect(verify(await token(idClaims))).resolves.toMatchObject({ tenant: 'tenant-a' });
    await expect(verify(await token(idClaims, `${endpoint}/${pool}`))).rejects.toThrow(
      TokenRejectedError,
    );
  });

  it('refuses keys hosted on another origin than the discovery endpoint', async () => {
    const verify = createCognitoVerifier({
      region,
      userPoolId: pool,
      clientId,
      endpointUrl: endpoint,
      fetch: fakeFetch([], issuer, 'https://evil.example/jwks'),
    });
    await expect(verify(await token(idClaims))).rejects.toThrow(/another host/);
  });
});
