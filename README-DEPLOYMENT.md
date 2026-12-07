# OneFP&A Enterprise — Deployment Guide (Vercel & Google Workspace)

This guide covers deploying OneFP&A Enterprise to **Vercel** with full Google Workspace (Drive & Sheets) integration and server-side Gemini AI features.

---

## 1. Environment Variables on Vercel

In your Vercel project settings, configure the following environment variables:

- `DATABASE_URL`: Your hosted PostgreSQL connection string (e.g., Neon Postgres).
- `GEMINI_API_KEY`: Your server-side Gemini API key.
- `FIREBASE_PROJECT_ID`: Your Firebase project ID (e.g., `lofty-monitor-jt3g1`).
- `FIREBASE_CLIENT_EMAIL`: Firebase service account client email.
- `FIREBASE_PRIVATE_KEY`: Firebase service account private key (with `\n` newlines).
- `VITE_FIREBASE_API_KEY`: Firebase Web API key for client-side Auth.
- `VITE_FIREBASE_AUTH_DOMAIN`: Firebase Auth domain (`<project>.firebaseapp.com`).
- `VITE_FIREBASE_PROJECT_ID`: Firebase project ID.
- `VITE_GOOGLE_OAUTH_CLIENT_ID`: Google Cloud OAuth Client ID for Google Drive & Sheets.

---

## 2. Google Cloud Console OAuth Setup

1. Go to the [Google Cloud Console](https://console.cloud.google.com/).
2. Create or select your Cloud Project.
3. Enable the **Google Drive API** and **Google Sheets API**.
4. Configure the OAuth Consent Screen:
   - User Type: **External** or **Internal**.
   - Scopes: `openid`, `email`, `profile`, `https://www.googleapis.com/auth/drive.appdata`, `https://www.googleapis.com/auth/drive.file`, `https://www.googleapis.com/auth/spreadsheets`.
5. Create OAuth 2.0 Client ID Credentials (Web Application):
   - Authorized JavaScript Origins: `https://<your-vercel-domain>.vercel.app` (and `http://localhost:3000` for local dev).
   - Authorized Redirect URIs: `https://<your-vercel-domain>.vercel.app` (and `http://localhost:3000`).

---

## 3. Build & Deployment Commands

- Local Development: `npm run dev`
- Production Build: `npm run build`
- Start Production Server: `npm start`
