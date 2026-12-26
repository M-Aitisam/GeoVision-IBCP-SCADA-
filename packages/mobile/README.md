# GeoVision Field Officer

Android app for field officers: login, dashboard, new report, my reports,
alerts and profile.

## Run

1. Start the backend so that the emulator and phones can reach it:

   ```
   cd packages/backend
   venv\Scripts\python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
   ```

2. Start an emulator from Android Studio (Device Manager), then:

   ```
   cd packages/mobile
   flutter pub get
   flutter run -d emulator-5554
   ```

The app uses `http://10.0.2.2:8000/api/v1`, which is your computer as the
emulator sees it. For anything else, pass the address:

```
# a phone on the same Wi-Fi
flutter run --dart-define=API_BASE_URL=http://<your-pc-ip>:8000/api/v1

# production
flutter build apk --release --dart-define=API_BASE_URL=https://your-api.vercel.app/api/v1
```

Plain `http` works in debug builds only; release builds need `https`. Release
builds are signed with the debug key until you add your own in
`android/app/build.gradle.kts`.

## Test the login

Use an account with the `field_officer` role and an assigned district.

- Right username, password and code: the dashboard opens.
- Wrong code: "Incorrect security code" and a new image. A code works once.
- Wrong password: "Incorrect username or password".
- An operator or administrator: "This app is for field officers only".
- Close and reopen the app within 30 minutes: it goes straight to the dashboard.

A login lasts 30 minutes (`ACCESS_TOKEN_EXPIRE_MINUTES` in the backend). After
that the server answers 401 and the app returns to the login screen.
