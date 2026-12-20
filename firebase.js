/**
 * Инициализация Firebase (бесплатный тариф Spark, без привязки карты).
 *
 * ИНСТРУКЦИЯ:
 * Замените значения в объекте firebaseConfig ниже на данные вашего проекта
 * из Firebase Console -> Project settings -> Your apps -> Web app.
 */

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth,
  setPersistence,
  browserLocalPersistence,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

// >>> ВСТАВЬТЕ ВАШ FIREBASE CONFIG СЮДА <<<
export const firebaseConfig = {
  apiKey: "AIzaSyCOXrUe29XHf1oRxg10ToUr_JMrC1U6nZU",
  authDomain: "secret-santa-e4eca.firebaseapp.com",
  projectId: "secret-santa-e4eca",
  storageBucket: "secret-santa-e4eca.firebasestorage.app",
  messagingSenderId: "988637088865",
  appId: "1:988637088865:web:769495787419a45f9c2e20",
  measurementId: "G-ZS1JEV404D",
};

export function isFirebaseConfigured() {
  return (
    Boolean(firebaseConfig.apiKey) &&
    Boolean(firebaseConfig.projectId) &&
    !firebaseConfig.apiKey.includes("YOUR_") &&
    !firebaseConfig.projectId.includes("YOUR_")
  );
}

let app = null;
let auth = null;
let db = null;

if (isFirebaseConfigured()) {
  try {
    app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    setPersistence(auth, browserLocalPersistence).catch((err) => {
      console.warn("Не удалось настроить persistence:", err);
    });
    db = getFirestore(app);
  } catch (err) {
    console.error("Ошибка инициализации Firebase:", err);
  }
}

export { app, auth, db };

export function assertFirebaseReady() {
  if (!isFirebaseConfigured() || !auth || !db) {
    const err = new Error(
      "Firebase ещё не настроен. Укажите ваш firebaseConfig в файле js/firebase.js."
    );
    err.code = "app/firebase-not-configured";
    throw err;
  }
}
