# FortiClient VPN

Keeps the free FortiClient VPN connected. Windows only.

## What it does

- The gateway ends every session after its authentication timeout, and the free FortiClient has no "always up". This plugin notices the end and presses FortiClient's own SAML Login again.
- It fills your password from the Windows Credential Manager into your identity provider's page. A push confirmation, if your provider asks for one, stays yours to give on your phone.
- The orbit shows a VPN chip with the session's end and a button to connect.

## What you need

FortiClient VPN (free edition) with an SSL-VPN connection that signs in with SAML, and your password in the Windows Credential Manager under the name the setup gives.

## Cost

Free.
