import http from 'node:http';
import crypto from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { buildAuthUrl, createOAuth2Client, GOOGLE_OAUTH_SCOPES } from '../src/services/google-auth.js';

async function main() {
  const config = loadConfig();
  if (!config.googleClientId || !config.googleClientSecret) {
    console.error('Error: Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env first.');
    process.exit(1);
  }

  const redirectUrl = new URL(config.googleRedirectUri);
  if (!['127.0.0.1', 'localhost'].includes(redirectUrl.hostname)) {
    console.error(`Error: GOOGLE_REDIRECT_URI must use localhost/127.0.0.1. Got: ${config.googleRedirectUri}`);
    process.exit(1);
  }

  const state = crypto.randomBytes(24).toString('hex');
  const oauth2Client = createOAuth2Client(config, { includeRefreshToken: false });
  const authUrl = buildAuthUrl(oauth2Client, state);

  const port = Number(redirectUrl.port || (redirectUrl.protocol === 'https:' ? 443 : 80));
  const callbackPath = redirectUrl.pathname || '/oauth/callback';

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
      if (reqUrl.pathname === '/oauth/start') {
        res.writeHead(302, { Location: authUrl });
        res.end();
        return;
      }
      if (reqUrl.pathname !== callbackPath) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }

      const returnedState = reqUrl.searchParams.get('state');
      const code = reqUrl.searchParams.get('code');
      const error = reqUrl.searchParams.get('error');

      if (error) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`Authorization error: ${error}`);
        console.error('Authorization denied or failed:', error);
        server.close();
        process.exit(1);
      }

      if (!returnedState || returnedState !== state) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Invalid or stale OAuth state parameter. Open http://127.0.0.1:' + port + '/oauth/start to try again.');
        console.warn(
          `Ignoring callback with ${returnedState ? 'mismatched (likely stale tab)' : 'missing'} OAuth state parameter. Still listening...`
        );
        return;
      }

      if (!code) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Missing authorization code.');
        server.close();
        process.exit(1);
      }

      const { tokens } = await oauth2Client.getToken(code);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h2>Authorization complete.</h2><p>You can close this tab and return to PowerShell.</p>');

      console.log('\nGoogle OAuth authorization succeeded.');
      if (tokens.refresh_token) {
        console.log('\nAdd this line to your local .env file (do NOT share or commit it):');
        console.log(`GOOGLE_REFRESH_TOKEN=${tokens.refresh_token}\n`);
      } else {
        console.warn(
          '\nNo refresh_token was returned. Revoke prior access in your Google Account security settings or ensure prompt=consent, then re-run this script.\n'
        );
      }
      server.close();
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('OAuth exchange failed. Check terminal output.');
      console.error('OAuth token exchange error:', err.message);
      server.close();
      process.exit(1);
    }
  });

  server.listen(port, '127.0.0.1', () => {
    console.log('Requested OAuth scopes:');
    for (const s of GOOGLE_OAUTH_SCOPES) {
      console.log(`  - ${s}`);
    }
    console.log(`\nOpen this short link in your browser (recommended, avoids URL wrapping):`);
    console.log(`  http://127.0.0.1:${port}/oauth/start\n`);
    console.log('Or open the full Google OAuth URL directly:');
    console.log(authUrl);
    console.log(`\nListening for OAuth callback on http://127.0.0.1:${port}${callbackPath} ...`);
  });
}

main().catch((err) => {
  console.error('Fatal:', err.message);
  process.exit(1);
});
