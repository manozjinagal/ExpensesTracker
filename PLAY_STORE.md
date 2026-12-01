# Publishing Wealfy on Google Play

This branch (`play-store`) is the public version of Wealfy. Your personal version with Google Sheet sync stays on `main`, untouched.

| | `main` (personal) | `play-store` (public) |
|---|---|---|
| App ID | `com.manoj.kharcha` | `com.manoj.wealfy` |
| Google Sheet sync | Yes | No |
| Backup, restore, Excel export | No | Yes |
| Internet permission | Yes (sheet sync) | None |
| Targets | Android 14 | Android 16 (required by Play) |
| Builds | Releases `v1.0.N` | Pre-releases `play-v1.0.N` (`.apk` + `.aab`) |

The two app IDs are different, so both apps can be installed on the same phone.

## 1. Signing key (do this before your first Play upload)

Play ties your app to the key that signs your first upload. Builds signed with the temporary debug key must **not** be uploaded.

Create a keystore once and keep it (and its password) safe, for example in a password manager:

```sh
keytool -genkeypair -keystore wealfy-upload.jks -alias wealfy -keyalg RSA -keysize 2048 -validity 10000
```

Add these repo secrets (*Settings → Secrets and variables → Actions*):

| Secret | Value |
|---|---|
| `KEYSTORE_BASE64` | `base64 -w0 wealfy-upload.jks` |
| `KEYSTORE_PASSWORD` | keystore password |
| `KEY_ALIAS` | `wealfy` |
| `KEY_PASSWORD` | key password |

Push to `play-store` (or run the workflow by hand) and use the new `.aab`. When you create the app in Play Console, keep **Play App Signing** on: Google holds the final signing key and your keystore becomes the "upload key".

## 2. Developer account

1. Sign up at <https://play.google.com/console> (one-time US$25 fee, ID verification).
2. Choose a **personal** account unless you have a registered business.

## 3. Create the app

- App name: **Wealfy** (search Play first to check nobody else uses it).
- Default language: English (India).
- App or game: App. Free.
- Category: **Finance**.

### Store listing text

**Short description (max 80 characters)**
> Track household spending month by month. Private, offline, no account.

**Full description**
> Wealfy is a simple, private expense tracker for your family's monthly spending.
>
> • See at a glance how much you've spent this month, what's left from your income, and what you saved.
> • Add an expense in seconds, or share a bank SMS to Wealfy and it fills in the amount, shop and date for you.
> • Categories made for Indian households: EMIs, family support, groceries, bills and recharges, fuel, farm, udhaar and more.
> • Mark spends as bank/UPI/cash or credit card, so card bills aren't counted twice.
> • Charts show where the money went and how each month compares with your income.
> • Jump to any month from the side drawer.
> • Export to Excel, and back up to your phone or Google Drive in one tap.
>
> Private by design: no account, no ads, no tracking, and no internet access. Your data stays on your phone.

### Graphics you need

- App icon 512 × 512 PNG
- Feature graphic 1024 × 500 PNG
- At least 2 phone screenshots (for example Home, Month drawer, Charts, Add expense)

## 4. App content forms

- **Privacy policy URL:** publish `PRIVACY.md` (for example with GitHub Pages, or as a public Google Doc) and paste the link. Add your contact email to it first.
- **Data safety:** "Does your app collect or share any of the required user data types?" → **No**. Wealfy has no internet permission, so nothing leaves the phone.
- **Ads:** No ads.
- **Content rating:** fill in the questionnaire. Wealfy has no user-generated content, sharing or gambling, so it should come out as Everyone/3+.
- **Target audience:** 18 and over.
- **Financial features declaration:** say Wealfy is a personal budgeting/expense tracker that does not provide loans, payments, banking or investment services.

## 5. Closed test (required for new personal accounts)

New personal accounts must run a closed test with **at least 12 testers opted in for 14 days in a row** before publishing to everyone.

1. *Testing → Closed testing → Create track*, upload the signed `.aab`.
2. Add testers by email (a Google Group is easiest) and share the opt-in link.
3. Ask them to install Wealfy from that link and keep it installed for the full 14 days, using it now and then.
4. After 14 days, *Apply for production access* and answer the questions about your test.

## 6. Production

Once approved, create a production release with the same (or newer) `.aab`. Every push to `play-store` builds a new `.aab` with a higher version code, ready to upload.
