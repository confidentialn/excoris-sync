<p align="center"><img src="logo.png" width="112" alt="Excoris Sync logo"></p>

# Excoris Sync

Keep an Obsidian vault in step with an end-to-end encrypted **Exodus Vault** on [excor.is](https://excor.is), so the AIs you use (Claude, ChatGPT, Cursor, Claude Code and others) can read your notes and add to them while they work.

## What it does

- **Notes:** two-way sync of Markdown notes between this vault and one Exodus Vault, keeping your folders.
- **Attachments:** images, PDFs, audio and any other files, up to 25 MB each (2 GB per vault).
- **Settings, themes and plugins (optional):** appearance, hotkeys, core plugin settings, themes, CSS snippets, and community plugins with their settings, so every device matches. Off until you turn it on.
- **Version history:** every earlier version of a note is kept for a year (up to 100 per note). Open a note and run **Show version history of this note** to view or restore one. Earlier versions of files are kept for 30 days.
- **Recover deleted notes** from the last year with the **Recover deleted notes** command.
- **End-to-end encrypted:** note titles and text, file names and file contents are encrypted **on your device** with your vault key before they're sent, and Excoris stores only ciphertext. One exception: while an AI uses the hosted connector, the connector holds the key in memory for that call (see [Security](https://excor.is/security)).
- **Never silently overwrites:** if something changed in both places since the last sync, you get both copies (`Note (from Excoris 2026-12-03).md`).
- **Deletes carefully:** deleting a note or file here deletes it on excor.is (it stays in version history), and deletions on excor.is go to your trash here. A note this device can't decrypt is never treated as deleted, and a sync that would delete many files at once stops and tells you instead.
- **Private folders:** list folders that never leave this device.
- **Your AIs can use it:** Claude, ChatGPT, Cursor and other AIs connected to the same Exodus Vault can read and add notes while they work.
- Syncs a few seconds after you edit, every few minutes in the background, and on demand (ribbon icon or the **Sync now** command).

## Setup

1. On [excor.is](https://excor.is), make an Exodus Vault (free) and add an AI to it.
2. In the vault, open **AIs & links** and copy that AI's connector link. It looks like `https://excor.is/c/agt_…/12/…/mcp`.
3. In Obsidian: **Settings → Community plugins → Excoris Sync**, paste the link, then press **Sync**.

The link contains your vault key, so keep it private. It's stored only in this plugin's `data.json`, which is never synced.

### Connect your AI apps

To add the same vault to Claude, ChatGPT or another AI app, press **Connect your AI** in the plugin settings (or run the **Connect your AI** command). It opens excor.is with the connector address and the steps for each app. Nothing secret is shown or copied in Obsidian; the app asks you to sign in to excor.is and pick an AI that's in this vault.

## Disclosures

- **Account required:** you need an Excoris account and an Exodus Vault on excor.is (free).
- **Network use:** the plugin talks only to the Excoris server in your connector link (`https://excor.is` by default) to send and receive your encrypted notes and files. Nothing else is sent: no analytics or telemetry.
- **Files outside the vault:** none. Settings (including the connector link) are stored in this plugin's `data.json` in your vault's config folder. That file is never synced.
- **Payments:** the plugin itself is free. Excoris has optional paid features on its website; the plugin doesn't need them.

## Privacy and security

- Privacy policy: https://excor.is/privacy.html
- Security details: https://excor.is/security
- Report a problem: security@excor.is

## Credits

Includes [TweetNaCl.js](https://tweetnacl.js.org) 1.0.3 (public domain) for encryption, unminified. The readable source is in `src/`.

## Licence

MIT. See [LICENSE](LICENSE).
