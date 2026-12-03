<p align="center"><img src="logo.png" width="112" alt="Excoris Sync logo"></p>

# Excoris Sync

Keep an Obsidian vault in step with an end-to-end encrypted **Exodus Vault** on [excor.is](https://excor.is), so the AIs you use (Claude, ChatGPT, Cursor, Claude Code and others) can read your notes and add to them while they work.

## What it does

- Two-way sync of Markdown notes between this vault and one Exodus Vault.
- Notes are encrypted **on your device** with your vault key before they're sent. Excoris stores only ciphertext and can't read them.
- Never silently overwrites: if a note changed in both places since the last sync, you get both copies (`Note (from Excoris 2026-12-03).md`).
- Never deletes notes.
- Syncs a few seconds after you edit, every few minutes in the background, and on demand (ribbon icon or the **Sync now** command).

## Setup

1. On [excor.is](https://excor.is), make an Exodus Vault (free) and add an AI to it.
2. In the vault, open **AIs & links** and copy that AI's connector link. It looks like `https://excor.is/c/agt_…/12/…/mcp`.
3. In Obsidian: **Settings → Community plugins → Excoris Sync**, paste the link, then press **Sync**.

The link contains your vault key, so keep it private.

## Disclosures

- **Account required:** you need an Excoris account and an Exodus Vault on excor.is (free).
- **Network use:** the plugin talks only to the Excoris server in your connector link (`https://excor.is` by default) to send and receive your encrypted notes. Nothing else is sent: no analytics or telemetry.
- **Files outside the vault:** none. Settings (including the connector link) are stored in this plugin's `data.json` in your vault's `.obsidian` folder.
- **Payments:** the plugin itself is free. Excoris has optional paid features on its website; the plugin doesn't need them.

## Privacy and security

- Privacy policy: https://excor.is/privacy.html
- Security details: https://excor.is/security
- Report a problem: security@excor.is

## Credits

Includes [TweetNaCl.js](https://tweetnacl.js.org) (public domain) for encryption.

## Licence

MIT. See [LICENSE](LICENSE).
