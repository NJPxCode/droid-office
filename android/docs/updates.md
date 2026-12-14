# Android app updates

## Distribution and decision

Droid Office ships one universal, release-signed APK through public GitHub releases, not Google Play. CI builds a new APK only when Android or its build inputs change. Its `versionCode` is the repository's global commit count at that build, also the last number in the APK's version. A Mac-only release carries the existing APK unchanged, with its original filename and version. The signing key stays the same, so an update keeps the app's data and paired offices.

The best fit is a user-triggered **Update now** button that downloads and verifies the APK inside the app, shows progress, and commits a native `PackageInstaller.Session`. There is no browser download, file-picker hunt, or storage permission in the normal flow. Updates never force the owner out of a worker's terminal.

## Options researched

| Option | Fit |
| --- | --- |
| Google Play flexible in-app updates | Excellent background-download UX for a Play-distributed app. Not usable for our GitHub distribution: the app must be available on Play and owned by the user's Play account, with matching package and signing key. Reconsider if we publish on Play; don't add a library that cannot update today's installs. |
| Download in-app, then `PackageInstaller` session | Chosen. Works on our Android 17+ baseline, preserves data, and lets Android own the install-source permission flow directly instead of pre-emptively bouncing the owner to `ACTION_MANAGE_UNKNOWN_APP_SOURCES`. On Android 17 QPR2+, committing the session triggers Android's inline **Only this time** / **Always allow** / **Don't allow** dialog. When permanent install permission is granted, `UPDATE_PACKAGES_WITHOUT_USER_ACTION` with `USER_ACTION_NOT_REQUIRED` completes the self-update without an extra confirmation prompt, while still handling `STATUS_PENDING_USER_ACTION` whenever Android requires confirmation. |
| Download in-app, then `ACTION_VIEW` + `FileProvider` | Earlier implementation. Pre-emptively checking `canRequestPackageInstalls()` and redirecting to Settings bypassed Android 17 QPR2's inline one-time/always-allow dialog and broke the "Ask every time" permission mode; `ACTION_VIEW` also always required an extra manual confirmation screen even after permanent permission was granted. |
| Android `DownloadManager`, then installer | Good for large downloads that must outlive process death. Adds a system download record, completion receiver, persistent IDs and querying/recovery, then still needs the installer and permission handling. Our current APK is about 21 MB. An app-owned cancellable download is simpler; rotation/navigation do not stop it, and finished downloads are reused. |
| An external updater such as Obtainium | Useful for owners who want an app to track many GitHub APKs, but asking everyone to install and configure another app is not the best built-in UX. |
| Open the latest release in the browser | Reliable last resort, but makes the owner download, find/open an APK and authorize a different install source. Keep it available when direct updating fails or isn't supported. |

## Implemented flow

1. Ask the connected office for `GET /api/mobile/app-release` once the app is in the foreground and connected. The office runs `gh api repos/nikships/droid-office/releases/latest` with the owner's signed-in `gh` and answers GitHub's release object trimmed to its tag, draft and prerelease flags and assets; it keeps a success for a minute and shares in-flight reads. Coalesce concurrent checks; throttle successful checks for an hour and failed checks for 15 minutes. Manual checks bypass that delay. A failed check shows the office's reason (`gh` missing or signed out, GitHub unreachable); the phone never asks GitHub's REST API itself. There is no timer, background worker or GitHub credential on the phone.
2. Ignore drafts and prereleases. Read Android's version from the release's APK filename, not the release tag, so a Mac-only release does not offer the unchanged APK again. Ignore version codes not higher than the installed code; reject APK versions newer than the containing release. Show a dismissible update snackbar once per version in the activity's saved state, plus a persistent control on the welcome screen and under **Offices → About**. A failed check never claims the app is up to date or removes an already-known update.
3. Accept only the exact `Droid-Office-<version>.apk` URL on that release in `nikships/droid-office`, with uploaded state, a sensible size and GitHub's SHA-256 digest. A newer release with incomplete/ambiguous metadata still offers the browser link.
4. Download only after **Update now**. Stream to a private `.part` file, limit the response size, verify the checksum, package, exact version, minimum Android version and installed signing certificates, then rename it to `.apk`. Errors and cancellations remove partial downloads. Never try a downgrade or a different package/key.
5. Stream the verified APK straight into a `PackageInstaller.Session` (`MODE_FULL_INSTALL`, locked to `context.packageName`, with `USER_ACTION_NOT_REQUIRED` and `PACKAGE_SOURCE_OTHER`) and commit with an explicit `PendingIntent` to the non-exported `UpdateInstallReceiver`. Never pre-emptively redirect to `ACTION_MANAGE_UNKNOWN_APP_SOURCES`.
6. When Android replies with `STATUS_PENDING_USER_ACTION` (including first-time permission, Android 17 QPR2's **Only this time** / **Always allow** / **Don't allow** dialog, the Settings prompt before QPR2, or any OS/policy confirmation), launch the system `Intent.EXTRA_INTENT` from the foreground activity. Cancelling returns cleanly to `Ready` with the verified APK kept for retry and the browser fallback available. Updating replaces the APK without uninstalling or clearing app data; Android closes the app while applying the update, and the owner reopens it afterwards.

The update object lives in the application's scope, not a screen. Downloads survive rotation and navigation, including **Keep using app**, but not process death. A completed cached APK is reverified and reused on the next update tap; an interrupted download restarts. Android may reclaim cache, so installation checks that the file still exists and downloads again if needed.

Debug builds have a different package (`.debug`), so they offer the latest-release link instead. Locally debug-signed release builds fail the signing-key check with an explanation, rather than leading the owner into an incompatible update. Key rotation would need an explicit signing-lineage change; today the updater requires the same current signer set.

## Limits

- GitHub's unauthenticated REST quota is 60 requests/hour per source IP, shared by every unauthenticated caller on the network (the phone on home Wi-Fi shares the Mac's public IP). Checking directly from the phone failed for whole hours at a time once anything else on the network used that quota, so checks go through the office's authenticated `gh` (5,000 requests/hour for the owner). Checking needs a connected office whose Mac has `gh` signed in. Failed checks are non-blocking, manual retry remains available, and the latest-release webpage is not the REST endpoint.
- There is no unattended download or installation, no forced update, and no attempt to bypass Android or a managed-device policy.
- Android's installer owns the final confirmation, cancellation and installation error UI. The app keeps a verified download ready for retry while its process is alive. It does not claim success merely because the installer opened.
- GitHub metadata/digest verification protects download integrity; Android's signature compatibility protects the installed app's identity. Neither is a substitute for protecting the release signing key.

## Sources

Official documentation researched on 2026-10-08:

- [Google Play in-app update flows](https://developer.android.com/guide/playcore/in-app-updates) and [ownership/testing requirements](https://developer.android.com/guide/playcore/in-app-updates/test).
- [How Google Play updates apps](https://developer.android.com/google/play/app-updates), including package, certificate and user-library requirements.
- [`PackageInstaller.SessionParams.setRequireUserAction`](https://developer.android.com/reference/android/content/pm/PackageInstaller.SessionParams#setRequireUserAction(int)), including self-update eligibility, SDK floors and required fallback.
- [`PackageManager.canRequestPackageInstalls`](https://developer.android.com/reference/android/content/pm/PackageManager#canRequestPackageInstalls()) and [`ACTION_MANAGE_UNKNOWN_APP_SOURCES`](https://developer.android.com/reference/android/provider/Settings#ACTION_MANAGE_UNKNOWN_APP_SOURCES).
- [FileProvider setup](https://developer.android.com/training/secure-file-sharing/setup-sharing) and [narrow-path/read-only sharing guidance](https://developer.android.com/privacy-and-security/risks/file-providers).
- [GitHub latest-release API](https://docs.github.com/en/rest/releases/releases#get-the-latest-release), [asset digests](https://github.blog/changelog/2025-06-03-releases-now-expose-digests-for-release-assets/) and [REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api).
