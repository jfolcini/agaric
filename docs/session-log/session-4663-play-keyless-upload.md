# Session 4663 — keyless Google Play upload

`publish-play.yml` no longer waits for a stored service-account JSON key. The job asks GitHub for an OIDC token, exchanges it through a Google Cloud workload identity pool, and acts as a service account the Play Console has invited, so nothing secret is stored and nothing expires. The Microsoft Store upload already logs in the same way. A manual run mints an access token whenever the two repository variables exist, so it shows the login works before there is anything to upload.

The Google side is in the project `agaric-play-publishing`: the service account `github-play-publisher` with no key, the pool `github`, and its provider `agaric`, which admits only `main` of `jfolcini/agaric`. In the Play Console, the account-wide rights are to release to testing tracks and to production. The Play app itself does not exist yet, because the developer account's identity check is still pending, so no upload has run.

Suites run: `prek` on the changed files.
