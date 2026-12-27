import { initializeApp, getApps } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged, User } from 'firebase/auth';
import { getFirestore, doc, setDoc, deleteDoc, getDocs, collection, getDoc } from 'firebase/firestore';
import type { Recipe } from '../types/kitchen';

function getFirebaseConfig() {
  try {
    const env = (import.meta as { env?: Record<string, string | undefined> }).env;
    const apiKey = env?.VITE_FIREBASE_API_KEY || '';
    const projectId = env?.VITE_FIREBASE_PROJECT_ID || '';
    if (!apiKey || !projectId) return null;
    return {
      apiKey,
      authDomain: env?.VITE_FIREBASE_AUTH_DOMAIN || `${projectId}.firebaseapp.com`,
      projectId,
      storageBucket: env?.VITE_FIREBASE_STORAGE_BUCKET || `${projectId}.appspot.com`,
      messagingSenderId: env?.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
      appId: env?.VITE_FIREBASE_APP_ID || '',
    };
  } catch {
    return null;
  }
}

let app: any = null;
let auth: any = null;
let db: any = null;

const config = getFirebaseConfig();
if (config && getApps().length === 0) {
  try {
    app = initializeApp(config);
    auth = getAuth(app);
    db = getFirestore(app);
  } catch {}
} else if (getApps().length > 0) {
  app = getApps()[0];
  auth = getAuth(app);
  db = getFirestore(app);
}

export { auth, db };

export async function signInWithGoogleUser(): Promise<User | null> {
  if (!auth) {
    throw new Error('Firebase Auth is not configured. Running in Guest Mode.');
  }
  const provider = new GoogleAuthProvider();
  const res = await signInWithPopup(auth, provider);
  return res.user;
}

export async function signOutUser(): Promise<void> {
  if (!auth) return;
  await signOut(auth);
}

export async function toggleSavedRecipeCloud(uid: string, recipe: Recipe, saved: boolean): Promise<void> {
  if (!db) {
    // localStorage fallback
    const key = `kitchenai_guest_saved_${uid || 'local'}`;
    try {
      const raw = localStorage.getItem(key);
      let list: Recipe[] = raw ? JSON.parse(raw) : [];
      if (saved) {
        if (!list.some(r => r.id === recipe.id)) list.push(recipe);
      } else {
        list = list.filter(r => r.id !== recipe.id);
      }
      localStorage.setItem(key, JSON.stringify(list));
    } catch {}
    return;
  }

  const ref = doc(db, 'users', uid, 'saved_recipes', recipe.id);
  if (saved) {
    await setDoc(ref, {
      id: recipe.id,
      title: recipe.title,
      cuisine: recipe.cuisine,
      continent: recipe.continent || 'Asia',
      imageUrl: recipe.imageUrl || '',
      savedAt: new Date().toISOString(),
    });
  } else {
    await deleteDoc(ref);
  }
}

export async function getSavedRecipesCloud(uid: string): Promise<Recipe[]> {
  if (!db) {
    try {
      const raw = localStorage.getItem(`kitchenai_guest_saved_${uid || 'local'}`);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  try {
    const snap = await getDocs(collection(db, 'users', uid, 'saved_recipes'));
    const list: Recipe[] = [];
    snap.forEach((docSnap: any) => {
      const d = docSnap.data();
      list.push({
        id: d.id,
        title: d.title,
        localizedTitles: {},
        cuisine: d.cuisine,
        continent: d.continent,
        imageUrl: d.imageUrl,
        difficulty: 'Easy',
        prepMinutes: 15,
        cookMinutes: 20,
        baseServings: 2,
        description: '',
        accentColor: '#1B7A43',
        ingredients: [],
        steps: [],
        nutrition: { calories: 350, proteinG: 15, carbsG: 40, fatG: 10, fiberG: 4, oilLevel: 'balanced', sugarLevel: 'balanced' },
        videoTutorials: [],
        tags: [],
        confirmedCount: 0,
        verifiedSource: 'ai-generated',
      } as unknown as Recipe);
    });
    return list;
  } catch {
    return [];
  }
}

export async function markCourseDayCompleteCloud(uid: string, day: number, completed: boolean): Promise<void> {
  if (!db) {
    try {
      const key = `kitchenai_guest_course_${uid || 'local'}`;
      const raw = localStorage.getItem(key);
      const days: number[] = raw ? JSON.parse(raw) : [];
      const updated = completed ? Array.from(new Set([...days, day])) : days.filter(d => d !== day);
      localStorage.setItem(key, JSON.stringify(updated));
    } catch {}
    return;
  }

  const ref = doc(db, 'users', uid, 'course_progress', String(day));
  if (completed) {
    await setDoc(ref, { completed: true, updatedAt: new Date().toISOString() });
  } else {
    await deleteDoc(ref);
  }
}
