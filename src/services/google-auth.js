import { google } from 'googleapis';

export const GOOGLE_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.readonly',
];

export function createOAuth2Client(config, { includeRefreshToken = true } = {}) {
  if (!config.googleClientId || !config.googleClientSecret) {
    throw new Error('Missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET.');
  }

  const client = new google.auth.OAuth2(
    config.googleClientId,
    config.googleClientSecret,
    config.googleRedirectUri || 'http://127.0.0.1:4000/oauth/callback'
  );

  if (includeRefreshToken) {
    if (!config.googleRefreshToken) {
      throw new Error('Missing GOOGLE_REFRESH_TOKEN. Run `npm run auth:google` first.');
    }
    client.setCredentials({
      refresh_token: config.googleRefreshToken,
    });
  }

  return client;
}

export function buildAuthUrl(oauth2Client, state) {
  return oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: GOOGLE_OAUTH_SCOPES,
    state,
    include_granted_scopes: true,
  });
}
