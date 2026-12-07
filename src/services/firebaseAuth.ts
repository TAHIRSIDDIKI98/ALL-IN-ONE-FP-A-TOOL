import { GoogleAuthProvider, signInWithPopup, signOut, type UserCredential } from 'firebase/auth';
import { auth, googleProvider } from '../lib/firebase.js';

let cachedGoogleAccessToken: string | null = null;

export async function signInWithGooglePopup(): Promise<UserCredential> {
  const credential = await signInWithPopup(auth, googleProvider);
  const oauth = GoogleAuthProvider.credentialFromResult(credential);
  cachedGoogleAccessToken = oauth?.accessToken ?? null;
  return credential;
}

export async function requestGoogleWorkspaceScopes(
  scopes?: readonly string[],
): Promise<string | null> {
  const provider = new GoogleAuthProvider();
  if (scopes && scopes.length > 0) {
    for (const scope of scopes) {
      provider.addScope(scope);
    }
  } else {
    provider.addScope('https://www.googleapis.com/auth/drive.appdata');
    provider.addScope('https://www.googleapis.com/auth/drive.file');
    provider.addScope('https://www.googleapis.com/auth/drive.metadata.readonly');
    provider.addScope('https://www.googleapis.com/auth/spreadsheets');
  }
  const credential = await signInWithPopup(auth, provider);
  const oauth = GoogleAuthProvider.credentialFromResult(credential);
  if (oauth?.accessToken) {
    cachedGoogleAccessToken = oauth.accessToken;
  }
  return cachedGoogleAccessToken;
}

export async function getFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  if (!auth.currentUser) return null;
  return auth.currentUser.getIdToken(forceRefresh);
}

export async function signOutFirebaseUser(): Promise<void> {
  clearCachedGoogleAccessToken();
  await signOut(auth);
}

export function getCachedGoogleAccessToken(): string | null {
  return cachedGoogleAccessToken;
}

export function clearCachedGoogleAccessToken(): void {
  cachedGoogleAccessToken = null;
}

export { auth, googleProvider };

