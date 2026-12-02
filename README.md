# EmoGo — experience-sampling app (Expo + FastAPI + MongoDB)

- `frontend/` Expo Router app (Android). Check-in = 1–5 mood + 1-second front-camera vlog + GPS.
  Data is saved to local SQLite first and uploaded to the backend (retries automatically when offline).
  Three daily reminders (09:00, 14:00, 20:00) via expo-notifications. A passive GPS fix is logged each time the app opens.
- `backend/` FastAPI + MongoDB (vlogs in GridFS).
  - `POST /api/sentiments`, `POST /api/gps`, `POST /api/vlogs` (multipart)
  - `GET /export` — data export page (view/play/download), `GET /export/{sentiments|gps|vlogs}.{csv|json}`, `GET /export/all.zip`
  - `GET /docs` — interactive API docs

## Run locally
    cd backend && pip install -r requirements.txt && MONGODB_URI=mongodb://localhost:27017 uvicorn main:app --reload
    cd frontend && npm install && npx expo start   # set expo.extra.apiUrl in app.json

## Build the Android preview APK
    cd frontend && npx eas-cli build -p android --profile preview
