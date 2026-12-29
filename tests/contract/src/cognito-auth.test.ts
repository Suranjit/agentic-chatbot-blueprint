/**
 * Login (spec §1, §6): a provisioned user signs in, and the API verifies the ID token's
 * signature against the issuer's JWKS and checks issuer, audience, token use and tenant.
 *
 * The emulator signs tokens with the real Cognito issuer string but serves OIDC discovery and the
 * JWKS itself, so the verifier always locates keys through discovery on the configured endpoint.
 */
import {
  AdminCreateUserCommand,
  AdminSetUserPasswordCommand,
  CognitoIdentityProviderClient,
  InitiateAuthCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { TokenRejectedError, cognitoIssuer, createCognitoVerifier } from '@chatbot/auth';
import { randomBytes } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { assertTarget, outputs, runId } from './env.js';

const idp = new CognitoIdentityProviderClient({});
let poolId: string;
let clientId: string;
let idToken: string;
let verify: ReturnType<typeof createCognitoVerifier>;
const region = process.env.AWS_REGION ?? 'us-east-1';

const username = `${runId}-member`;
const tenant = 'tenant-a';
// Satisfies the pool policy (12+ chars, upper, lower, digit); never logged.
const password = `Pw1${randomBytes(12).toString('base64url')}aA`;

beforeAll(async () => {
  await assertTarget();
  ({ UserPoolId: poolId, UserPoolClientId: clientId } = await outputs());
  await idp.send(
    new AdminCreateUserCommand({
      UserPoolId: poolId,
      Username: username,
      MessageAction: 'SUPPRESS',
      UserAttributes: [{ Name: 'custom:tenant', Value: tenant }],
    }),
  );
  await idp.send(
    new AdminSetUserPasswordCommand({
      UserPoolId: poolId,
      Username: username,
      Password: password,
      Permanent: true,
    }),
  );
  // On the emulator lane AWS_ENDPOINT_URL serves discovery + JWKS; on AWS it is unset.
  verify = createCognitoVerifier({
    region,
    userPoolId: poolId,
    clientId,
    endpointUrl: process.env.AWS_ENDPOINT_URL,
  });
});

describe('cognito: sign-in and token verification', () => {
  it('USER_PASSWORD_AUTH returns ID and access tokens', async () => {
    const res = await idp.send(
      new InitiateAuthCommand({
        ClientId: clientId,
        AuthFlow: 'USER_PASSWORD_AUTH',
        AuthParameters: { USERNAME: username, PASSWORD: password },
      }),
    );
    expect(res.AuthenticationResult?.IdToken).toBeTruthy();
    expect(res.AuthenticationResult?.AccessToken).toBeTruthy();
    idToken = res.AuthenticationResult!.IdToken!;
  });

  it('verifies the ID token (RS256 via OIDC discovery) and reads the tenant claim', async () => {
    expect(idToken, 'sign-in test must pass first').toBeTruthy();
    const identity = await verify(idToken);
    expect(identity.tokenUse).toBe('id');
    expect(identity.tenant).toBe(tenant);
    // AWS always names the real Cognito issuer. AWS Emulator 1.0.1502+ names its own endpoint
    // (docs/emulator-compatibility.md); the verifier accepts that only on the emulator lane.
    if (process.env.TARGET === 'aws') {
      expect(identity.claims.iss).toBe(cognitoIssuer(region, poolId));
    } else {
      expect([
        cognitoIssuer(region, poolId),
        `${process.env.AWS_ENDPOINT_URL?.replace(/\/+$/, '')}/${poolId}`,
      ]).toContain(identity.claims.iss);
    }
  });

  it('rejects a token whose payload was tampered with', async () => {
    expect(idToken, 'sign-in test must pass first').toBeTruthy();
    const [h, p, sig] = idToken.split('.');
    const claims = JSON.parse(Buffer.from(p!, 'base64url').toString());
    claims['custom:tenant'] = 'tenant-b';
    const forged = `${h}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${sig}`;
    await expect(verify(forged)).rejects.toBeInstanceOf(TokenRejectedError);
  });
});
