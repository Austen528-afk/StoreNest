# Physical pilot installation and USB enrollment

This pilot uses a non-debuggable, separately installed Android package, `za.storenest.bankbridge.pilot` (Android 9 or newer). Its release capture policy rejects every publisher. It has no Internet permission. USB transfers only an operator challenge and a handset-signed enrollment response. The isolated receiver records enrollment. The phone's regular upload status can still say Unprovisioned. Continuous uploads and payment detection are outside this installation milestone.

## Windows installation and publisher checks

Install Android SDK Platform-Tools and Build-Tools 35.0.0 using Android Studio's SDK Manager. Put the pilot APK in a private local directory. In PowerShell there, use the SDK location displayed by Android Studio, normally:

```powershell
$sdk = "$env:LOCALAPPDATA\Android\Sdk"
$adb = "$sdk\platform-tools\adb.exe"
$verify = "$sdk\build-tools\35.0.0\apksigner.bat"
$apk = ".\StoreNest-Bank-Bridge-Pilot.apk"
(Get-FileHash $apk -Algorithm SHA256).Hash
& $verify verify --verbose --print-certs $apk
```

Compare the APK file digest and the signer certificate digest independently against the private delivery message. Stop on any mismatch or failed verification. On the dedicated handset, enable Developer options (usually tap Build number seven times), then USB debugging. Connect to your trusted PC over a data-capable USB cable, unlock the phone and approve only this computer's debugging prompt.

```powershell
& $adb devices -l
& $adb -d shell getprop ro.build.version.sdk
& $adb -d install $apk
& $adb -d shell am start -n za.storenest.bankbridge.pilot/za.storenest.bankbridge.BridgeActivity
```

Continue only with one authorized physical device, SDK 28 or higher and a successful fresh installation. If Android reports that the pilot already exists, check the signer and existing enrollment before replacing it. Open **Continue to status**. Check the full 64-hex Local device identity, run the local queue health check, close and reopen the app and confirm the same fingerprint. A reinstall after uninstall or data reset can require a new key and enrollment.

Capitec's personal banking page links to a Google Play listing with package ID `capitec.acuity.mobile.prod`. Record the installation channel and installed version. Inspect the installed base APK locally:

```powershell
$pkg = 'capitec.acuity.mobile.prod'
& $adb -d shell pm list packages -i $pkg
& $adb -d shell dumpsys package $pkg | Select-String 'versionName=|versionCode=' | Select-Object -First 2
$base = @(& $adb -d shell pm path $pkg | ForEach-Object { $_.Trim() } | Where-Object { $_ -match '^package:.*/base\.apk$' })
if ($base.Count -ne 1) { throw 'Could not uniquely identify the installed base APK.' }
$local = Join-Path ([System.IO.Path]::GetTempPath()) ("capitec-" + [guid]::NewGuid() + ".apk")
try {
    & $adb -d pull ($base[0].Substring(8)) $local
    if ($LASTEXITCODE -ne 0) { throw 'Base APK read failed.' }
    & $verify verify --verbose --print-certs $local
    if ($LASTEXITCODE -ne 0) { throw 'Installed APK verification failed.' }
} finally { if (Test-Path $local) { Remove-Item -LiteralPath $local } }
```

Record each **signer certificate SHA-256 digest**. Compare with a Capitec-confirmed fingerprint or an independently provisioned official-store reference for the same distribution channel and signing lineage. If the bank's app or handset restricts debugging or APK extraction, stop and leave those protections in place. A valid self-signature, installer string or matching package name alone does not authenticate the publisher.

In Bank Bridge choose **Notification access settings and consent**, then **Review optional access in Android settings**. Select **StoreNest Bank Bridge Pilot**, read the system disclosure, and allow only with the owner's consent. Return to **Continue to status**. Check access granted, listener connected, cloud transmission disabled, and a stable device fingerprint. Android's restricted-setting or enterprise policy may prevent the grant. Record that state if it occurs. The identity check and USB enrollment do not require notification access.

## Isolated operator workstation

Use a trusted Linux host or WSL with Docker, Node 24/npm, PostgreSQL client, Bash, openssl, curl, and the pilot branch checkout. For the following commands start in the repository root. Use an encrypted local, unsynced directory for credentials and handoffs. The commands create a new PostgreSQL 17 container bound to loopback. If the name or port is in use, stop and inspect the conflict. Never point these fixture scripts at an existing database.

```bash
set -eu
umask 077
work=$(mktemp -d "$HOME/storenest-pilot.XXXXXXXX")
for role in root rx enroll admin; do openssl rand -hex 32 > "$work/$role.pass"; done
docker run -d --name storenest-physical-pilot-pg \
  --publish 127.0.0.1:55432:5432 \
  --mount "type=bind,src=$work/root.pass,dst=/run/secrets/pg-password,readonly" \
  -e POSTGRES_PASSWORD_FILE=/run/secrets/pg-password postgres:17
until docker exec storenest-physical-pilot-pg pg_isready -U postgres >/dev/null; do sleep 1; done
npm ci --ignore-scripts --prefix server/bank-bridge
(
  export BRIDGE_TEST_PG_PASSWORD="$(cat "$work/root.pass")"
  export BRIDGE_RX_PASSWORD="$(cat "$work/rx.pass")"
  export BRIDGE_ENROLL_PASSWORD="$(cat "$work/enroll.pass")"
  export BRIDGE_ADMIN_PASSWORD="$(cat "$work/admin.pass")"
  node tests/bank-bridge/setup.cjs
  export PGHOST=127.0.0.1 PGPORT=55432 PGDATABASE=bridge_step4_dev PGUSER=postgres
  export PGPASSWORD="$BRIDGE_TEST_PG_PASSWORD"
  bash tests/bank-bridge/financial-fixture.sh
  for f in server/bank-bridge/migrations/{002_candidate_matching,003_security}.sql tests/bank-bridge/candidate-checkout.sql; do
    psql -X --no-password -v ON_ERROR_STOP=1 -f "$f" >/dev/null
  done
)
export NODE_ENV=development BRIDGE_DEV_RECEIVER=enabled BRIDGE_DEV_ENROLLMENT=enabled
operator() {
  BRIDGE_ADMIN_PASSWORD="$(cat "$work/admin.pass")" node server/bank-bridge/operator.cjs "$@"
}
```

Verify the approved **synthetic** destination against the repository fixture in `tests/bank-bridge/candidate-checkout.sql` before running the following approval. Supply no real bank account data. The program prints the approved destination UUID as JSON.

```bash
dest=$(printf '%s' '{"bank_name":"TEST","account_holder":"TEST","account_number":"TEST ONLY","branch_code":"TEST"}' |
  operator approve-test-destination | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8"))')
```

## Physical enrollment ceremony

1. Compare the full handset device fingerprint in person. Enter it as `fingerprint` below. Check the operator clock. Issue only when the phone is present. A challenge is single use and expires.
2. The challenge and response each contain a short-lived credential. Transfer over a direct USB data cable or a personally controlled USB drive. Use local storage in the Android document picker. Keep both files out of chat, email, clipboard sync and cloud providers.
3. In **Continue to status → USB pilot enrollment → Open challenge**, select the private challenge file. Compare the device and destination UUIDs shown by the phone with the operator values. Tap **Sign proof** and save `pilot-proof.json` locally. Copy it back to the operator private directory. The Android Keystore private key stays on the phone.
4. Submit the file from the operator workstation to its loopback receiver. The HTTP status must be **201**. A 401, expired challenge or fingerprint mismatch leaves enrollment unconfirmed. Issue a fresh challenge only after reviewing the cause. Do not create another enrollment just to check the first one.
5. Close the enrollment process and remove the transferred challenge and proof from the PC, phone and transfer medium. Retain the device UUID and public fingerprint in the operator record. For a lost or reset phone use `operator revoke "$device"` before replacement. Disable USB debugging after the ceremony. The pilot app can have its notification access revoked in Android settings.

```bash
read -r -p 'Full device fingerprint on handset: ' fingerprint
operator issue "$dest" "$fingerprint" "$work/challenge.json"
device=$(node -p 'require(process.argv[1]).device' "$work/challenge.json")
printf 'Compare on handset: device %s, destination %s\n' "$device" "$dest"
# Perform the USB file exchange. Place the returned proof at "$work/pilot-proof.json".
(
  export BRIDGE_RX_PASSWORD="$(cat "$work/rx.pass")"
  export BRIDGE_ENROLL_PASSWORD="$(cat "$work/enroll.pass")"
  exec node server/bank-bridge/local.cjs
) &
receiver_pid=$!
# Continue only after the receiver has started and remains the owner of 127.0.0.1:54334.
sleep 1
kill -0 "$receiver_pid"
curl --noproxy '*' --silent --show-error --output /dev/null --write-out '%{http_code}\n' \
  -H 'Content-Type: application/json' --data-binary @"$work/pilot-proof.json" \
  http://127.0.0.1:54334/api/bank-bridge/v1/enroll
kill "$receiver_pid"
```

Stop here. A 201 establishes device enrollment against the synthetic destination only. Publisher authentication and an owner-reviewed, redacted example of the notification format are separate prerequisites for any later parser change. The expected handback is the Android version, package/version/installer, signer certificate digest, device public fingerprint, listener state and enrollment HTTP status if performed. No banking credentials, raw notifications, challenge or proof are needed.
