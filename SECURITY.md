# Security

Report a vulnerability privately with **Report a vulnerability** on this repository's Security tab, or through the contact form at
https://blitframe.com/#contact. Please do not open a public issue for it.

Every release is built by GitHub Actions from `main`, signed, and published with a build provenance attestation; releases are
immutable. To check a download: `gh attestation verify Blitframe-AE.zxp --repo Blitframe/blitframe-ae-plugin`.

What the panel does with an account:

- It signs in through the system browser with OAuth 2.1 (authorization code with PKCE, a loopback redirect on `127.0.0.1` on a port
  the system picks, `state`, `nonce` and issuer checks). It never sees the password.
- It may only create and update projects, variations, versions, uploads and package imports and exports. It cannot render, delete,
  manage keys or webhooks, or change the account or workspace.
- New profiles store encrypted tokens under `%APPDATA%\Blitframe\Blitframe for After Effects`. Existing installations keep
  their original directory so all panel versions share the same token files and locks. Windows DPAPI protects tokens for
  the current user. The panel locks each file during refresh and revokes the token on Disconnect.
- Each sign-in server has a separate encrypted token file and lock. An existing connection stays with its original server until
  sign-out. The panel prefers a current Blitframe connection and keeps an empty marker after sign-out so an older account stays signed out.
- All traffic is HTTPS with certificate checks. The panel loads no remote pages or scripts, and shows server text as text.
- Released packages are signed and timestamped, ship without a debug port, and contain no credentials.
