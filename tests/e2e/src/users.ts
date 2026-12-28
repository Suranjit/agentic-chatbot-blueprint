import {
  AdminCreateUserCommand,
  AdminSetUserPasswordCommand,
  CognitoIdentityProviderClient,
  InitiateAuthCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { randomBytes } from 'node:crypto';

const idp = new CognitoIdentityProviderClient({});

export interface TestUser {
  username: string;
  password: string;
  tenant: string;
}

/** Give an existing user a new random password (when the saved one is lost). */
export async function resetPassword(
  userPoolId: string,
  username: string,
  tenant: string,
): Promise<TestUser> {
  const password = `Aa1-${randomBytes(12).toString('base64url')}`;
  await idp.send(
    new AdminSetUserPasswordCommand({
      UserPoolId: userPoolId,
      Username: username,
      Password: password,
      Permanent: true,
    }),
  );
  return { username, password, tenant };
}

/** Create a confirmed user in `tenant` with a random password. */
export async function createUser(
  userPoolId: string,
  username: string,
  tenant: string,
): Promise<TestUser> {
  const password = `Aa1-${randomBytes(12).toString('base64url')}`;
  await idp.send(
    new AdminCreateUserCommand({
      UserPoolId: userPoolId,
      Username: username,
      MessageAction: 'SUPPRESS',
      UserAttributes: [{ Name: 'custom:tenant', Value: tenant }],
    }),
  );
  await idp.send(
    new AdminSetUserPasswordCommand({
      UserPoolId: userPoolId,
      Username: username,
      Password: password,
      Permanent: true,
    }),
  );
  return { username, password, tenant };
}

export async function idToken(clientId: string, u: TestUser): Promise<string> {
  const r = await idp.send(
    new InitiateAuthCommand({
      ClientId: clientId,
      AuthFlow: 'USER_PASSWORD_AUTH',
      AuthParameters: { USERNAME: u.username, PASSWORD: u.password },
    }),
  );
  const t = r.AuthenticationResult?.IdToken;
  if (!t) throw new Error('no ID token');
  return t;
}
