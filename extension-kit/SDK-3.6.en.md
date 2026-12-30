# SDK 3.6 · official executable modules

Local preview. Operators need a one-time platform upgrade covering API, worker, BFF and both SPAs. Published .94 and .76 support the previous profile and cannot load a 3.6 executable.

## Compatible installations

1. Back up the database, settings and encryption key. Verify the source and SHA-256 of the entire .rzx.
2. Sign in as the DEV owner and open the official catalog in Extensions. Disable an existing installation, including a previous 2.2.0 profile. Retain the data.
3. Upload the package. Verify version, publisher, reviewer, SHA-256 and each grant. Confirm with the panel's configured second factor or password.
4. Confirm the saved connection again after changing generations. Active Premium and valid scopes are required. Check login, notifications and automation settings. Previous sessions close and cancelled jobs stay cancelled.
5. To roll back, disable the extension, select a stored executable version, activate it and confirm the connection again. A data-only profile is ineligible for rollback. Restoring a previous host generation requires a separate recovery plan. Refresh other browser tabs.

## Trust and format

The host pins an identifier, publisher, six grants, ABI and two independent Ed25519 public keys. The RZX/NATIVE/3.6 prefix ends in LF, followed by a four-byte big-endian JSON length, canonical index, two signatures over that entire header, and Brotli sections in api, bff, admin, cabinet order. The signed index covers each compressed length and both compressed and original SHA-256 hashes. Packages are limited to 2 MiB and each decoded section to 4 MiB. The registry stores a sealed index and the original bytes in parts. Control checks the complete archive digest, generation and grants.

Native modules have trusted integration privileges. Node contexts separate namespaces and provide no operating system sandbox. Third-party publishers cannot install executable modules. The public kit provides no signing credentials or grants for this path. Use [WASM](SDK-3.4.en.md) and [governed actions](SDK-3.5.en.md) for third-party code. New ports, privileges, routes and schema changes require a compatible platform release.
