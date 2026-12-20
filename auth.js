/**
 * Модуль авторизации (Firebase Anonymous Authentication).
 * Пользователю не требуется регистрация или пароль — сессия создаётся автоматически
 * и сохраняется в браузере между перезагрузками страницы.
 */

import {
  signInAnonymously,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { auth, isFirebaseConfigured, assertFirebaseReady } from "./firebase.js";

let authReadyPromise = null;

/**
 * Ожидает восстановления существующей сессии Firebase Auth.
 * @returns {Promise<import("https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js").User|null>}
 */
export function waitForAuthState() {
  if (!isFirebaseConfigured() || !auth) {
    return Promise.resolve(null);
  }
  if (!authReadyPromise) {
    authReadyPromise = new Promise((resolve) => {
      const unsubscribe = onAuthStateChanged(
        auth,
        (user) => {
          unsubscribe();
          resolve(user);
        },
        (error) => {
          console.error("Ошибка проверки сессии:", error);
          unsubscribe();
          resolve(null);
        }
      );
    });
  }
  return authReadyPromise;
}

/**
 * Возвращает текущего пользователя или выполняет анонимный вход.
 * @returns {Promise<import("https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js").User>}
 */
export async function ensureSignedIn() {
  assertFirebaseReady();

  const existing = await waitForAuthState();
  if (existing) {
    return existing;
  }

  if (auth.currentUser) {
    return auth.currentUser;
  }

  const credential = await signInAnonymously(auth);
  authReadyPromise = Promise.resolve(credential.user);
  return credential.user;
}

/**
 * Возвращает UID текущего пользователя, если он авторизован.
 */
export function getCurrentUid() {
  return auth?.currentUser?.uid || null;
}

/**
 * Подписка на изменения состояния авторизации.
 */
export function subscribeAuth(callback) {
  if (!isFirebaseConfigured() || !auth) {
    callback(null);
    return () => {};
  }
  return onAuthStateChanged(auth, callback);
}
