/**
 * Модуль личных вишлистов и просмотра вишлиста получателя.
 * Путь в Firestore: rooms/{ROOM_CODE}/wishlists/{OWNER_UID}/items/{ITEM_ID}
 *
 * Права доступа контролируются Firestore Security Rules:
 * - Владелец может читать и изменять только свой вишлист.
 * - После жеребьёвки Тайный Санта может ТОЛЬКО ЧИТАТЬ вишлист своего получателя.
 * - Остальные участники (включая организатора) доступа к чужим вишлистам не имеют.
 */

import {
  collection,
  doc,
  addDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  orderBy,
  getCountFromServer,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { db, assertFirebaseReady } from "./firebase.js";
import { normalizeRoomCode } from "./rooms.js";

/**
 * Проверяет корректность URL (разрешены только http:// и https://).
 * Защищает от javascript: и некорректных ссылок.
 */
export function validateWishUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    return { valid: true, url: "" };
  }

  let candidate = trimmed;
  // Если пользователь вставил ссылку без протокола, например "example.com/item"
  if (!/^https?:\/\//i.test(candidate)) {
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+/i.test(candidate)) {
      candidate = `https://${candidate}`;
    } else {
      return {
        valid: false,
        error: "Ссылка должна начинаться с https:// или http://",
      };
    }
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return {
        valid: false,
        error: "Разрешены только ссылки с http:// или https://",
      };
    }
    return { valid: true, url: parsed.toString() };
  } catch {
    return {
      valid: false,
      error: "Пожалуйста, введите корректную ссылку на товар.",
    };
  }
}

/**
 * Синхронизирует счётчик вишлиста в карточке участника (без раскрытия содержимого).
 */
async function syncWishlistStatus(roomCode, ownerUid) {
  try {
    const itemsRef = collection(db, "rooms", roomCode, "wishlists", ownerUid, "items");
    const countSnap = await getCountFromServer(itemsRef);
    const count = countSnap.data().count;

    const participantRef = doc(db, "rooms", roomCode, "participants", ownerUid);
    await updateDoc(participantRef, {
      hasWishlist: count > 0,
      wishlistCount: count,
    });
  } catch (err) {
    // Не блокируем основную операцию, если обновление счётчика не удалось
    console.warn("Не удалось обновить статус вишлиста:", err);
  }
}

/**
 * Добавляет новое желание в личный вишлист.
 */
export async function addWishItem(roomCode, ownerUid, { title, url, description, price }) {
  assertFirebaseReady();
  const code = normalizeRoomCode(roomCode);
  const cleanTitle = String(title || "").trim();

  if (!cleanTitle) {
    throw new Error("Укажите название подарка.");
  }

  const urlCheck = validateWishUrl(url);
  if (!urlCheck.valid) {
    throw new Error(urlCheck.error);
  }

  const itemsRef = collection(db, "rooms", code, "wishlists", ownerUid, "items");
  const docRef = await addDoc(itemsRef, {
    title: cleanTitle,
    url: urlCheck.url,
    description: String(description || "").trim(),
    price: String(price || "").trim(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  await syncWishlistStatus(code, ownerUid);
  return docRef.id;
}

/**
 * Обновляет существующее желание.
 */
export async function updateWishItem(
  roomCode,
  ownerUid,
  itemId,
  { title, url, description, price }
) {
  assertFirebaseReady();
  const code = normalizeRoomCode(roomCode);
  const cleanTitle = String(title || "").trim();

  if (!cleanTitle) {
    throw new Error("Укажите название подарка.");
  }

  const urlCheck = validateWishUrl(url);
  if (!urlCheck.valid) {
    throw new Error(urlCheck.error);
  }

  const itemRef = doc(db, "rooms", code, "wishlists", ownerUid, "items", itemId);
  await updateDoc(itemRef, {
    title: cleanTitle,
    url: urlCheck.url,
    description: String(description || "").trim(),
    price: String(price || "").trim(),
    updatedAt: serverTimestamp(),
  });
}

/**
 * Удаляет желание из личного вишлиста.
 */
export async function deleteWishItem(roomCode, ownerUid, itemId) {
  assertFirebaseReady();
  const code = normalizeRoomCode(roomCode);
  const itemRef = doc(db, "rooms", code, "wishlists", ownerUid, "items", itemId);
  await deleteDoc(itemRef);
  await syncWishlistStatus(code, ownerUid);
}

/**
 * Подписка на вишлист владельца или назначенного получателя.
 */
export function subscribeWishlist(roomCode, ownerUid, onData, onError) {
  assertFirebaseReady();
  const code = normalizeRoomCode(roomCode);
  const q = query(
    collection(db, "rooms", code, "wishlists", ownerUid, "items"),
    orderBy("createdAt", "desc")
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((d) => ({
        id: d.id,
        ...d.data(),
      }));
      onData(items);
    },
    (error) => {
      console.error("Ошибка загрузки вишлиста:", error);
      if (onError) onError(error);
    }
  );
}
